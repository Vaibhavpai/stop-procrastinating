import React, { useCallback, useEffect, useRef, useState } from "react";
import { Camera, CameraOff, Crosshair, Eye, EyeOff } from "lucide-react";
import { sendDesktopAlert } from "./notify.js";

const WASM_URL = "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.22-rc.20250304/wasm";
const MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task";

const YAW_THRESHOLD_DEG = 18; // head turned left/right
const PITCH_THRESHOLD_DEG = 15; // head tilted up/down (e.g. phone)
const GAZE_THRESHOLD = 0.52; // eye blendshape score (0..1)
const DEBOUNCE_MS = 2500; // 2.5s continuous distraction before alerting
const COOLDOWN_MS = 10000; // min gap between sound alerts
const SAMPLE_MS = 200; // ~5 FPS

function landmarksToHeadPose(lm) {
  // Stable geometric head-pose estimate from core facial landmarks
  const nose = lm[1];
  const left = lm[234];
  const right = lm[454];
  const top = lm[10];
  const bottom = lm[152];
  if (!nose || !left || !right || !top || !bottom) return null;

  const faceW = Math.max(0.01, Math.hypot(right.x - left.x, right.y - left.y));
  const faceH = Math.max(0.01, Math.hypot(bottom.x - top.x, bottom.y - top.y));
  const midX = (left.x + right.x) / 2;
  const midY = (top.y + bottom.y) / 2;

  // Normalized nose offset relative to face center -> degrees
  const yaw = ((nose.x - midX) / (faceW * 0.5)) * 45;
  const pitch = ((nose.y - midY) / (faceH * 0.5)) * 40;
  return { yaw, pitch };
}

function getEyeGazeScore(blendshapes) {
  const cats = blendshapes?.[0]?.categories;
  if (!cats) return { score: 0, dir: "" };
  const map = {};
  for (const c of cats) map[c.categoryName] = c.score;
  const leftOut = Math.max(map.eyeLookOutLeft || 0, map.eyeLookInRight || 0);
  const rightOut = Math.max(map.eyeLookOutRight || 0, map.eyeLookInLeft || 0);
  const lookDown = Math.max(map.eyeLookDownLeft || 0, map.eyeLookDownRight || 0);
  const lookUp = Math.max(map.eyeLookUpLeft || 0, map.eyeLookUpRight || 0);

  const candidates = [
    ["eyes left", leftOut],
    ["eyes right", rightOut],
    ["eyes down", lookDown],
    ["eyes up", lookUp],
  ].sort((a, b) => b[1] - a[1]);
  return { dir: candidates[0][0], score: candidates[0][1] };
}

function playUrgentAlert() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;
    [740, 520, 740, 980].forEach((freq, i) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "square";
      osc.frequency.setValueAtTime(freq, now + i * 0.14);
      gain.gain.setValueAtTime(0.0001, now + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.14, now + i * 0.14 + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.12);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 0.13);
    });
    setTimeout(() => ctx.close().catch(() => {}), 900);
  } catch {}
}

export default function FocusMonitor({ soundOn = true, showToast }) {
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState("idle"); // idle | loading | focused | warning | away | noface | error
  const [errorMsg, setErrorMsg] = useState("");
  const [distractions, setDistractions] = useState(0);
  const [awaySec, setAwaySec] = useState(0);
  const [alertOpen, setAlertOpen] = useState(false);
  const [alertReason, setAlertReason] = useState("");
  const [pose, setPose] = useState({ yaw: 0, pitch: 0, gaze: 0 });
  const [baseline, setBaseline] = useState(null);

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const landmarkerRef = useRef(null);
  const timerRef = useRef(null);
  const awaySinceRef = useRef(null);
  const lastAlertRef = useRef(0);
  const baselineRef = useRef(null);
  const calibSamplesRef = useRef([]);
  const lastPoseRef = useRef({ yaw: 0, pitch: 0 });

  useEffect(() => {
    baselineRef.current = baseline;
  }, [baseline]);

  const stopMonitor = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (videoRef.current) videoRef.current.srcObject = null;
    awaySinceRef.current = null;
    calibSamplesRef.current = [];
    baselineRef.current = null;
    setBaseline(null);
    setAwaySec(0);
    setAlertOpen(false);
    setStatus("idle");
  }, []);

  useEffect(() => () => stopMonitor(), [stopMonitor]);

  const startMonitor = useCallback(async () => {
    if (!navigator.mediaDevices?.getUserMedia) {
      setErrorMsg("Webcam isn't supported in this browser.");
      setStatus("error");
      return;
    }
    setErrorMsg("");
    setStatus("loading");
    setDistractions(0);
    calibSamplesRef.current = [];
    baselineRef.current = null;
    setBaseline(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 320 }, height: { ideal: 240 }, facingMode: "user" },
        audio: false,
      });
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }

      if (!landmarkerRef.current) {
        const vision = await import("@mediapipe/tasks-vision");
        const fileset = await vision.FilesetResolver.forVisionTasks(WASM_URL);
        const opts = (delegate) => ({
          baseOptions: { modelAssetPath: MODEL_URL, delegate },
          runningMode: "VIDEO",
          numFaces: 1,
          minFaceDetectionConfidence: 0.45,
          minFacePresenceConfidence: 0.45,
          minTrackingConfidence: 0.45,
          outputFaceBlendshapes: true,
        });
        landmarkerRef.current = await vision.FaceLandmarker.createFromOptions(fileset, opts("GPU")).catch(() =>
          vision.FaceLandmarker.createFromOptions(fileset, opts("CPU"))
        );
      }

      setStatus("focused");
      awaySinceRef.current = null;

      timerRef.current = setInterval(() => {
        const video = videoRef.current;
        const lm = landmarkerRef.current;
        if (!video || !lm || video.readyState < 2) return;

        let res;
        try {
          res = lm.detectForVideo(video, performance.now());
        } catch {
          return;
        }

        const now = Date.now();
        const face = res?.faceLandmarks?.[0];

        if (!face) {
          if (!awaySinceRef.current) awaySinceRef.current = now;
          const elapsed = now - awaySinceRef.current;
          setAwaySec(Number((elapsed / 1000).toFixed(1)));
          if (elapsed >= DEBOUNCE_MS) {
            setStatus("noface");
            setAlertReason("No face detected in front of your screen.");
            setAlertOpen(true);
            if (now - lastAlertRef.current >= COOLDOWN_MS) {
              lastAlertRef.current = now;
              setDistractions((c) => c + 1);
              if (soundOn) playUrgentAlert();
              sendDesktopAlert("LOCK IN — Come back!", "No face detected.", { sound: false });
              showToast?.("No face detected — lock back in!", "err");
            }
          } else {
            setStatus("warning");
          }
          return;
        }

        const raw = landmarksToHeadPose(face);
        if (!raw) return;
        lastPoseRef.current = raw;

        // Auto-calibrate posture from the first 5 detected frames
        if (!baselineRef.current) {
          calibSamplesRef.current.push(raw);
          if (calibSamplesRef.current.length >= 5) {
            const avgYaw =
              calibSamplesRef.current.reduce((s, p) => s + p.yaw, 0) / calibSamplesRef.current.length;
            const avgPitch =
              calibSamplesRef.current.reduce((s, p) => s + p.pitch, 0) / calibSamplesRef.current.length;
            const base = { yaw: avgYaw, pitch: avgPitch };
            baselineRef.current = base;
            setBaseline(base);
          }
          setStatus("focused");
          return;
        }

        const dyaw = raw.yaw - baselineRef.current.yaw;
        const dpitch = raw.pitch - baselineRef.current.pitch;
        const gaze = getEyeGazeScore(res.faceBlendshapes);
        setPose({
          yaw: Math.round(dyaw),
          pitch: Math.round(dpitch),
          gaze: Math.round(gaze.score * 100),
        });

        const headAway = Math.abs(dyaw) > YAW_THRESHOLD_DEG || Math.abs(dpitch) > PITCH_THRESHOLD_DEG;
        const eyesAway = gaze.score > GAZE_THRESHOLD;
        const lookingAway = headAway || eyesAway;

        if (lookingAway) {
          if (!awaySinceRef.current) awaySinceRef.current = now;
          const elapsed = now - awaySinceRef.current;
          setAwaySec(Number((elapsed / 1000).toFixed(1)));
          if (elapsed >= DEBOUNCE_MS) {
            setStatus("away");
            const reason = headAway
              ? Math.abs(dyaw) > YAW_THRESHOLD_DEG
                ? `Head turned away (${Math.round(Math.abs(dyaw))}°).`
                : `Looking ${dpitch > 0 ? "down" : "up"} (${Math.round(Math.abs(dpitch))}°).`
              : `Gaze drifted (${gaze.dir}, ${Math.round(gaze.score * 100)}%).`;
            setAlertReason(reason);
            setAlertOpen(true);
            if (now - lastAlertRef.current >= COOLDOWN_MS) {
              lastAlertRef.current = now;
              setDistractions((c) => c + 1);
              if (soundOn) playUrgentAlert();
              sendDesktopAlert("LOCK IN — Eyes back on screen!", reason, { sound: false });
              showToast?.("Eyes back on your screen!", "err");
            }
          } else {
            setStatus("warning");
          }
        } else {
          awaySinceRef.current = null;
          setAwaySec(0);
          setAlertOpen(false);
          setStatus("focused");
        }
      }, SAMPLE_MS);
    } catch (err) {
      stopMonitor();
      setEnabled(false);
      setStatus("error");
      setErrorMsg(
        err?.name === "NotAllowedError"
          ? "Camera permission denied. Allow camera access in browser settings."
          : "Couldn't start focus monitor. Check camera access and internet for initial model download."
      );
    }
  }, [showToast, soundOn, stopMonitor]);

  function toggle() {
    if (enabled) {
      setEnabled(false);
      stopMonitor();
    } else {
      setEnabled(true);
      startMonitor();
    }
  }

  function calibrate() {
    const base = { ...lastPoseRef.current };
    baselineRef.current = base;
    setBaseline(base);
    awaySinceRef.current = null;
    setAwaySec(0);
    setAlertOpen(false);
    showToast?.("Calibrated straight-ahead posture!", "ok");
  }

  const badgeText = {
    idle: "Off",
    loading: "Loading model…",
    focused: "Focused",
    warning: "Looking away…",
    away: "Off-screen! Lock in",
    noface: "No face detected",
    error: "Error",
  }[status];

  const videoBorderColor =
    status === "focused"
      ? "#22c55e"
      : status === "warning"
      ? "#ffd84d"
      : status === "away" || status === "noface"
      ? "#ef4444"
      : "#141414";

  return (
    <div className="monitor-card">
      <div className="monitor-head">
        <div>
          <strong style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem" }}>
            {status === "focused" ? <Eye size={16} /> : <EyeOff size={16} />}
            Vision Focus Monitor (On-Device)
          </strong>
          <small style={{ display: "block" }}>
            Tracks head pose + eye gaze locally in your browser. Video never leaves your device.
          </small>
        </div>
        <div className="actions" style={{ marginTop: 0 }}>
          <span className={`monitor-pill ${status}`}>{badgeText}</span>
          {enabled && status !== "loading" && (
            <button type="button" className="btn ghost sm" onClick={calibrate} title="Set current posture as center">
              <Crosshair size={13} /> Calibrate
            </button>
          )}
          <button type="button" className={`btn sm ${enabled ? "danger" : "sun"}`} onClick={toggle}>
            {enabled ? (
              <>
                <CameraOff size={14} /> Stop monitor
              </>
            ) : (
              <>
                <Camera size={14} /> Enable camera
              </>
            )}
          </button>
        </div>
      </div>

      {errorMsg && (
        <small style={{ color: "#b91c1c", display: "block", marginTop: "0.5rem", fontWeight: 600 }}>
          {errorMsg}
        </small>
      )}

      <div className="monitor-body" hidden={!enabled}>
        <video
          ref={videoRef}
          muted
          playsInline
          className="monitor-video"
          style={{ borderColor: videoBorderColor, boxShadow: `0 0 0 2px ${videoBorderColor}` }}
        />
        <div className="monitor-stats">
          <div>
            <small>Yaw (L/R)</small>
            <strong>{pose.yaw}°</strong>
          </div>
          <div>
            <small>Pitch (U/D)</small>
            <strong>{pose.pitch}°</strong>
          </div>
          <div>
            <small>Eye gaze</small>
            <strong>{pose.gaze}%</strong>
          </div>
          <div>
            <small>Alerts</small>
            <strong>{distractions}</strong>
          </div>
          <small style={{ gridColumn: "1 / -1" }}>
            Triggers after 2.5s looking away (head &gt;18°/15° or gaze &gt;52%). Auto-calibrates on start.
          </small>
          {(status === "warning" || status === "away" || status === "noface") && (
            <div style={{ gridColumn: "1 / -1" }}>
              <div className="bar-track" style={{ marginTop: "0.2rem", height: "0.45rem" }}>
                <div
                  className="bar-fill"
                  style={{
                    width: `${Math.min(100, (awaySec / (DEBOUNCE_MS / 1000)) * 100)}%`,
                    background: awaySec >= 2.5 ? "#ef4444" : "#ffd84d",
                  }}
                />
              </div>
              <small style={{ fontWeight: 700, color: awaySec >= 2.5 ? "#b91c1c" : "#141414" }}>
                Away: {awaySec.toFixed(1)}s / 2.5s
              </small>
            </div>
          )}
        </div>
      </div>

      {alertOpen && (
        <div className="focus-alert-overlay" role="alertdialog" aria-live="assertive">
          <div className="focus-alert-modal">
            <div className="focus-alert-icon">
              <EyeOff size={32} />
            </div>
            <h2>Hey — Lock back in!</h2>
            <p>{alertReason || "You looked away from your screen."}</p>
            <div className="focus-alert-meta">
              <span>Away for {awaySec.toFixed(1)}s</span>
              <span>Alerts: {distractions}</span>
            </div>
            <button
              type="button"
              className="btn sun"
              style={{ width: "100%", marginTop: "0.85rem", justifyContent: "center" }}
              onClick={() => {
                setAlertOpen(false);
                awaySinceRef.current = null;
                setAwaySec(0);
              }}
            >
              I'm back — resume focus
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
