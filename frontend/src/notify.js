let audioCtx = null;

export function unlockAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === "suspended") audioCtx.resume();
  } catch {}
}

export function playChime() {
  try {
    unlockAudio();
    if (!audioCtx) return;
    const now = audioCtx.currentTime;
    const notes = [587.33, 880.0, 1174.66]; // D5 -> A5 -> D6 bright chime
    notes.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(freq, now + i * 0.14);
      gain.gain.setValueAtTime(0.0001, now + i * 0.14);
      gain.gain.exponentialRampToValueAtTime(0.22, now + i * 0.14 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.14 + 0.45);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + i * 0.14);
      osc.stop(now + i * 0.14 + 0.48);
    });
  } catch {}
}

export function notifSupported() {
  return typeof window !== "undefined" && "Notification" in window;
}

export async function requestNotifPermission() {
  unlockAudio();
  if (!notifSupported()) return "unsupported";
  if (Notification.permission === "granted") return "granted";
  try {
    return await Notification.requestPermission();
  } catch {
    return "denied";
  }
}

export function sendDesktopAlert(title, body, { sound = true } = {}) {
  if (sound) playChime();
  if (notifSupported() && Notification.permission === "granted") {
    try {
      const n = new Notification(title, {
        body,
        requireInteraction: true,
        tag: `lockin-${title}-${Date.now()}`,
      });
      n.onclick = () => {
        window.focus();
        n.close();
      };
      return true;
    } catch {}
  }
  return false;
}

const FIRED_KEY = "lockin_fired_alerts_v1";

export function hasAlertFired(id) {
  try {
    const raw = JSON.parse(localStorage.getItem(FIRED_KEY) || "[]");
    return raw.includes(id);
  } catch {
    return false;
  }
}

export function markAlertFired(id) {
  try {
    const raw = JSON.parse(localStorage.getItem(FIRED_KEY) || "[]");
    const next = [...new Set([...raw, id])].slice(-200);
    localStorage.setItem(FIRED_KEY, JSON.stringify(next));
  } catch {}
}


function urlBase64ToUint8Array(base64String) {
  const padding = "=".repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, "+").replace(/_/g, "/");
  const raw = window.atob(base64);
  return Uint8Array.from([...raw].map((ch) => ch.charCodeAt(0)));
}

export async function subscribeWebPush(apiFn) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) {
    return { ok: false, reason: "unsupported" };
  }
  const keyInfo = await apiFn("/api/push/key");
  if (!keyInfo.configured || !keyInfo.public_key) {
    return { ok: false, reason: "unconfigured" };
  }
  const reg = await navigator.serviceWorker.register("/sw.js", { scope: "/" });
  await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: urlBase64ToUint8Array(keyInfo.public_key),
    });
  }
  await apiFn("/api/push/subscribe", "POST", sub.toJSON());
  return { ok: true };
}
