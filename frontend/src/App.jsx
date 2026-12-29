import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, MotionConfig, motion } from "framer-motion";
import {
  ArrowRight,
  Bell,
  Calendar,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Copy,
  Crosshair,
  Flame,
  Globe,
  LayoutDashboard,
  ListTodo,
  LogOut,
  Menu,
  MessageSquare,
  Mic,
  Paperclip,
  Phone,
  Plus,
  Search,
  Send,
  Settings,
  Sparkles,
  Square,
  StickyNote,
  Target,
  Timer,
  Trash2,
  Trophy,
  UserPlus,
  Users,
  Volume2,
  X,
  Zap,
} from "lucide-react";
import { api, clearStoredToken, fmtDue, fmtHour, getToken, initials, plusMinutesIST, toISTIso } from "./api.js";
import AuthScreen from "./AuthScreen.jsx";
import { EN_STRINGS, loadLocaleStrings } from "./i18n.js";
import FocusMonitor from "./FocusMonitor.jsx";
import LanguageDropdown from "./LanguageDropdown.jsx";
import {
  hasAlertFired,
  markAlertFired,
  notifSupported,
  requestNotifPermission,
  sendDesktopAlert,
  subscribeWebPush,
  unlockAudio,
} from "./notify.js";

const WORKSPACE_NAV = [
  { id: "today", label: "Overview", icon: LayoutDashboard },
  { id: "focus", label: "Focus Session", icon: Crosshair },
  { id: "tasks", label: "Tasks", icon: ListTodo },
  { id: "calendar", label: "Calendar", icon: Calendar },
  { id: "goals", label: "Goals", icon: Target },
  { id: "league", label: "League", icon: Trophy },
  { id: "friends", label: "Friends", icon: Users },
  { id: "chat", label: "Assistant", icon: MessageSquare },
  { id: "notes", label: "Memory", icon: StickyNote },
];
const ACCOUNT_NAV = [{ id: "profile", label: "Profile & Settings", icon: Settings }];
const PAGE_META = {
  today: { title: "Overview", sub: "Focus on one tiny step right now." },
  focus: { title: "Focus Session", sub: "Quick start or tell the agent what you're locking in on." },
  tasks: { title: "Tasks", sub: "Break big tasks down, reschedule, or send to Google Calendar." },
  calendar: { title: "Calendar & Planner", sub: "Click any day to expand into a 24-hour hour-by-hour planner." },
  goals: { title: "Goals", sub: "Set daily, short-term, and long-term goals with clear durations." },
  league: { title: "Weekly League", sub: "Compete with bots and friends using real XP from tasks, goals & streaks." },
  friends: { title: "Friends & Streaks", sub: "Add friends by code and keep each other consistent." },
  chat: { title: "Assistant", sub: "Same LangGraph agent as WhatsApp — plus bill/PDF uploads." },
  notes: { title: "Memory", sub: "Semantic notes and document recall powered by pgvector." },
  profile: { title: "Profile & Settings", sub: "Manage your schedule, buddy links, and call nudges." },
};
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const VIEW_T = { duration: 0.22, ease: [0.22, 1, 0.36, 1] };

function linkify(text) {
  return String(text)
    .split(/(https?:\/\/[^\s]+)/g)
    .map((part, i) =>
      /^https?:\/\//.test(part) ? (
        <a key={i} href={part} target="_blank" rel="noopener noreferrer">
          {part}
        </a>
      ) : (
        <React.Fragment key={i}>{part}</React.Fragment>
      )
    );
}

export default function App() {
  const [tab, setTab] = useState("today");
  const [navOpen, setNavOpen] = useState(false);
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState("");
  const [toast, setToast] = useState(null);
  const [queuedPrompt, setQueuedPrompt] = useState("");
  const [sprintSec, setSprintSec] = useState(0);
  const [notifPerm, setNotifPerm] = useState(() => (notifSupported() ? Notification.permission : "unsupported"));
  const [soundOn, setSoundOn] = useState(() => localStorage.getItem("lockin_sound") !== "off");
  const [strings, setStrings] = useState(EN_STRINGS);
  const [translating, setTranslating] = useState(false);
  const t = useCallback((key) => strings[key] || EN_STRINGS[key] || key, [strings]);
  const prevSprintSecRef = useRef(0);
  const toastTimer = useRef(null);

  const showToast = useCallback((text, kind = "") => {
    setToast({ text, kind });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3200);
  }, []);

  const refresh = useCallback(async () => {
    const d = await api("/api/me");
    setData(d);
    setLoadError("");
    return d;
  }, []);

  const enableNotifications = useCallback(async () => {
    const perm = await requestNotifPermission();
    setNotifPerm(perm);
    if (perm === "granted") {
      try {
        const pushRes = await subscribeWebPush(api);
        if (pushRes.ok) {
          showToast("Background Web Push enabled (works even when closed)!", "ok");
        } else {
          sendDesktopAlert("Lock In alerts enabled", "You'll get a popup + chime while this tab is open.", { sound: true });
          showToast("Desktop notifications enabled!", "ok");
        }
      } catch {
        sendDesktopAlert("Lock In alerts enabled", "You'll get a popup + chime while this tab is open.", { sound: true });
        showToast("Desktop notifications enabled!", "ok");
      }
    } else if (perm === "denied") {
      showToast("Notifications blocked — allow them in your browser site settings.", "err");
    }
  }, [showToast]);

  useEffect(() => {
    const unlock = () => unlockAudio();
    window.addEventListener("pointerdown", unlock, { once: true });
    return () => window.removeEventListener("pointerdown", unlock);
  }, []);

  // Poll every 15s so due reminders pop up even when this tab is in the background
  useEffect(() => {
    const id = setInterval(() => {
      refresh().catch(() => {});
    }, 15000);
    return () => clearInterval(id);
  }, [refresh]);

  // Fire native OS notification + chime when a task hits its due time
  useEffect(() => {
    if (!data?.tasks) return;
    const nowMs = Date.now();
    data.tasks.forEach((t) => {
      if (!t.due) return;
      const dueMs = new Date(t.due).getTime();
      if (Number.isNaN(dueMs)) return;
      const alertId = `task-${t.id}-${t.due}`;
      // Alert if due now (and within the last 12 hours so old overdue tasks don't spam on load)
      if (dueMs <= nowMs && nowMs - dueMs < 12 * 3600 * 1000 && !hasAlertFired(alertId)) {
        markAlertFired(alertId);
        const msg = t.steps?.length === 1 && t.steps[0].toLowerCase() === t.title.toLowerCase()
          ? t.title
          : `${t.title} — first step: ${t.steps?.[0] || t.title}`;
        sendDesktopAlert("Lock In Reminder", msg, { sound: soundOn });
        showToast(`Reminder: ${t.title}`, "ok");
      }
    });
  }, [data?.tasks, soundOn, showToast]);

  // Fire alert when a 10-minute focus sprint hits 00:00
  useEffect(() => {
    if (prevSprintSecRef.current > 0 && sprintSec === 0) {
      sendDesktopAlert("Focus sprint finished!", "Time's up. Did you finish? Mark done or start another 10 min.", { sound: soundOn });
      showToast("Focus sprint finished!", "ok");
    }
    prevSprintSecRef.current = sprintSec;
  }, [sprintSec, soundOn, showToast]);

  useEffect(() => {
    const lang = data?.profile?.lang || "en-IN";
    let cancelled = false;
    loadLocaleStrings(lang, api)
      .then((dict) => {
        if (!cancelled) setStrings(dict);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [data?.profile?.lang]);

  useEffect(() => {
    const onExpired = () => {
      setData(null);
      setLoadError("Session expired — please log in again.");
    };
    window.addEventListener("lockin:auth-expired", onExpired);
    return () => window.removeEventListener("lockin:auth-expired", onExpired);
  }, []);

  useEffect(() => {
    if (!getToken()) return;
    refresh().catch((e) => setLoadError(e.message));
  }, [refresh]);

  useEffect(() => {
    if (!data?.sprint?.ends) {
      setSprintSec(0);
      return;
    }
    const endMs = new Date(data.sprint.ends).getTime();
    const tick = () => setSprintSec(Math.max(0, Math.ceil((endMs - Date.now()) / 1000)));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [data?.sprint?.ends]);

  const sortedTasks = useMemo(() => {
    if (!data?.tasks) return [];
    return [...data.tasks].sort((a, b) => (a.due || "9").localeCompare(b.due || "9"));
  }, [data]);

  const selectTab = (id) => {
    setTab(id);
    setNavOpen(false);
  };

  if (!getToken() || (loadError && !data)) {
    return (
      <AuthScreen
        initialError={getToken() ? loadError : ""}
        onAuth={() => {
          setLoadError("");
          refresh().catch((e) => setLoadError(e.message));
        }}
      />
    );
  }

  if (!data) {
    return <div className="center-screen">Loading workspace…</div>;
  }

  const meta = {
    title: t(`title_${tab}`) || PAGE_META[tab].title,
    sub: t(`sub_${tab}`) || PAGE_META[tab].sub,
  };
  const weekDone = data.week.reduce((a, b) => a + b, 0);
  const sprintText = `${String(Math.floor(sprintSec / 60)).padStart(2, "0")}:${String(
    sprintSec % 60
  ).padStart(2, "0")}`;

  const renderNavItem = ({ id, label, icon: Icon }) => {
    const active = tab === id;
    const translated = t(`nav_${id}`) || label;
    return (
      <button
        key={id}
        type="button"
        className={`nav-item${active ? " active" : ""}`}
        aria-current={active ? "page" : undefined}
        onClick={() => selectTab(id)}
      >
        {active && (
          <>
            <motion.span
              layoutId="side-bg"
              className="nav-active-bg"
              transition={{ type: "spring", stiffness: 460, damping: 36 }}
            />
            <motion.span
              layoutId="side-bar"
              className="nav-active-bar"
              transition={{ type: "spring", stiffness: 460, damping: 36 }}
            />
          </>
        )}
        <span className="nav-content">
          <Icon size={17} />
          <span>{translated}</span>
        </span>
        {id === "tasks" && data.tasks.length > 0 && <span className="nav-badge">{data.tasks.length}</span>}
        {id === "goals" && (data.goals || []).filter((g) => !g.done).length > 0 && (
          <span className="nav-badge">{(data.goals || []).filter((g) => !g.done).length}</span>
        )}
        {id === "friends" && data.friend_count > 0 && <span className="nav-badge">{data.friend_count}</span>}
      </button>
    );
  };

  return (
    <MotionConfig reducedMotion="user">
      <div className="app-shell">
        {navOpen && <div className="scrim" onClick={() => setNavOpen(false)} />}

        <aside className={`sidebar${navOpen ? " open" : ""}`} aria-label="Sidebar navigation">
          <div className="brand-row">
            <div className="brand-mark" aria-hidden="true">
              <img src="/dashboard/logo.png" alt="" style={{ width: "100%", height: "100%", objectFit: "contain" }} />
            </div>
            <div>
              <div className="brand-name">Lock In</div>
              <span className="brand-sub">{t("brand_sub")}</span>
            </div>
          </div>

          <div className="nav-group">
            <div className="nav-heading">{t("nav_workspace")}</div>
            {WORKSPACE_NAV.map(renderNavItem)}
          </div>

          <div className="nav-group" style={{ marginTop: "1.1rem" }}>
            <div className="nav-heading">{t("nav_account")}</div>
            {ACCOUNT_NAV.map(renderNavItem)}
          </div>

          {sprintSec > 0 && (
            <button type="button" className="sidebar-sprint" onClick={() => selectTab("today")}>
              <div>
                <strong>Focus sprint</strong>
                <small>Active now</small>
              </div>
              <span className="mono">{sprintText}</span>
            </button>
          )}

          <div className="sidebar-footer">
            <button type="button" className="user-chip" onClick={() => selectTab("profile")}>
              <div className="avatar">{initials(data.profile.name)}</div>
              <div className="meta">
                <strong>{data.profile.name || "Set up profile"}</strong>
                <small>
                  {fmtHour(data.profile.wake)} – {fmtHour(data.profile.sleep)} IST
                </small>
              </div>
            </button>
            <button
              type="button"
              className="btn ghost sm"
              style={{ width: "100%", marginTop: "0.45rem", justifyContent: "center" }}
              onClick={() => {
                clearStoredToken();
                setData(null);
                setLoadError("");
              }}
            >
              <LogOut size={14} /> Log out
            </button>
          </div>
        </aside>

        <div className="workspace">
          <div className="mobile-bar">
            <button type="button" className="btn ghost sm" onClick={() => setNavOpen(true)} aria-label="Open menu">
              <Menu size={17} /> Menu
            </button>
            <strong style={{ fontSize: "0.94rem" }}>{meta.title}</strong>
            <div className="avatar" style={{ width: "2rem", height: "2rem", fontSize: "0.78rem" }} onClick={() => selectTab("profile")}>
              {initials(data.profile.name)}
            </div>
          </div>

          <main className="page">
            <header className="page-header">
              <div>
                <h1>{meta.title}</h1>
                <p>{meta.sub}</p>
              </div>
              <div className="header-actions">
                <LanguageDropdown
                  languages={data.languages || [{ code: "en-IN", name: "English", native: "English (India)" }]}
                  value={data.profile?.lang || "en-IN"}
                  disabled={translating}
                  onChange={async (nextLang) => {
                    const chosen = (data.languages || []).find((l) => l.code === nextLang);
                    setTranslating(true);
                    showToast(`Switching to ${chosen ? chosen.name : nextLang}…`);
                    try {
                      await api("/api/profile", "PUT", {
                        name: data.profile.name || "",
                        about: data.profile.about || "",
                        wake: Number(data.profile.wake ?? 8),
                        sleep: Number(data.profile.sleep ?? 22),
                        lang: nextLang,
                      });
                      const dict = await loadLocaleStrings(nextLang, api);
                      setStrings(dict);
                      await refresh();
                      showToast(`Language set to ${chosen ? `${chosen.name} (${chosen.native})` : nextLang}`, "ok");
                    } catch (err) {
                      showToast(err.message, "err");
                    } finally {
                      setTranslating(false);
                    }
                  }}
                />
                {notifPerm !== "granted" && notifPerm !== "unsupported" && (
                  <button type="button" className="btn sun sm" onClick={enableNotifications}>
                    <Bell size={15} /> {t("btn_enable_alerts")}
                  </button>
                )}
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={async () => {
                    try {
                      await api("/api/sprint/start", "POST");
                      showToast("10-minute focus sprint started!", "ok");
                      await refresh();
                      setTab("today");
                    } catch (e) {
                      showToast(e.message, "err");
                    }
                  }}
                >
                  <Timer size={15} /> {sprintSec > 0 ? sprintText : t("btn_start_sprint")}
                </button>
                <button type="button" className="btn sm" onClick={() => selectTab("tasks")}>
                  <Plus size={15} /> {t("btn_new_task")}
                </button>
              </div>
            </header>

            <AnimatePresence mode="wait">
              <motion.div
                key={tab}
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                transition={VIEW_T}
              >
                {tab === "today" && (
                  <TodayView
                    data={data}
                    t={t}
                    first={sortedTasks[0]}
                    nextTasks={sortedTasks.slice(1, 5)}
                    weekDone={weekDone}
                    sprintSec={sprintSec}
                    sprintText={sprintText}
                    refresh={refresh}
                    showToast={showToast}
                    goTab={selectTab}
                  />
                )}
                {tab === "focus" && (
                  <FocusView
                    quote={data.quote}
                    sprintSec={sprintSec}
                    sprintText={sprintText}
                    soundOn={soundOn}
                    refresh={refresh}
                    showToast={showToast}
                  />
                )}
                {tab === "tasks" && (
                  <TasksView
                    tasks={sortedTasks}
                    refresh={refresh}
                    showToast={showToast}
                    onBreakDown={(title) => {
                      setQueuedPrompt(`Break this into 3 small steps and add it as a task: ${title}`);
                      setTab("chat");
                    }}
                  />
                )}
                {tab === "calendar" && (
                  <CalendarView
                    tasks={data.tasks || []}
                    goals={data.goals || []}
                    profile={data.profile}
                    refresh={refresh}
                    showToast={showToast}
                  />
                )}
                {tab === "goals" && (
                  <GoalsView goals={data.goals || []} refresh={refresh} showToast={showToast} />
                )}
                {tab === "league" && <LeagueView showToast={showToast} />}
                {tab === "friends" && <FriendsView showToast={showToast} refreshParent={refresh} />}
                {tab === "chat" && (
                  <ChatView
                    draft={data.draft}
                    defaultLang={data.profile?.lang || "en-IN"}
                    whatsappUrl={data.whatsapp_url}
                    whatsappLinked={Boolean(data.account?.whatsapp_linked)}
                    whatsappPhone={data.account?.whatsapp_linked ? data.account.user_id : ""}
                    refresh={refresh}
                    showToast={showToast}
                    queuedPrompt={queuedPrompt}
                    clearQueuedPrompt={() => setQueuedPrompt("")}
                  />
                )}
                {tab === "notes" && <NotesView showToast={showToast} />}
                {tab === "profile" && (
                  <ProfileView
                    data={data}
                    refresh={refresh}
                    showToast={showToast}
                    notifPerm={notifPerm}
                    soundOn={soundOn}
                    setSoundOn={(val) => {
                      setSoundOn(val);
                      localStorage.setItem("lockin_sound", val ? "on" : "off");
                    }}
                    enableNotifications={enableNotifications}
                  />
                )}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>

        <AnimatePresence>
          {toast && (
            <motion.div
              className={`toast${toast.kind ? " " + toast.kind : ""}`}
              initial={{ opacity: 0, y: 16 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: 10 }}
              transition={{ type: "spring", stiffness: 420, damping: 32 }}
              role="status"
            >
              {toast.text}
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

function TodayView({ data, t = (k) => k, first, nextTasks, weekDone, sprintSec, sprintText, refresh, showToast, goTab }) {
  const maxWeek = Math.max(1, ...data.week);
  const now = new Date();

  return (
    <>
      {data.quote && (
        <section className="focus-quote-bar" style={{ marginBottom: "1rem" }}>
          <Sparkles size={18} style={{ flexShrink: 0 }} />
          <div>
            <div className="quote-eyebrow" style={{ marginBottom: "0.15rem" }}>
              {t("daily_motivation")}
            </div>
            <p>"{data.quote}"</p>
          </div>
        </section>
      )}
      <div className="kpi-grid">
        <div className="kpi">
          <div className="kpi-top">
            <span>{t("kpi_open_tasks")}</span>
            <ListTodo size={15} />
          </div>
          <motion.div
            key={`open-${data.tasks.length}`}
            initial={{ scale: 1.18, opacity: 0.5 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 360, damping: 24 }}
            className="kpi-val"
          >
            {data.tasks.length}
          </motion.div>
          <div className="kpi-sub">{first ? "1 next step ready" : "All clear"}</div>
        </div>
        <div className="kpi">
          <div className="kpi-top">
            <span>{t("kpi_done_7d")}</span>
            <CheckCircle2 size={15} />
          </div>
          <motion.div
            key={`done-${weekDone}`}
            initial={{ scale: 1.18, opacity: 0.5 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 360, damping: 24 }}
            className="kpi-val"
          >
            {weekDone}
          </motion.div>
          <div className="kpi-sub">Completed tasks</div>
        </div>
        <div className="kpi">
          <div className="kpi-top">
            <span>{t("kpi_streak")}</span>
            <Flame size={16} className={data.streak > 0 ? "streak-flame active" : "streak-flame"} />
          </div>
          <motion.div
            key={`streak-${data.streak}`}
            initial={{ scale: 1.18, opacity: 0.5 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 360, damping: 24 }}
            className="kpi-val"
            style={{ display: "flex", alignItems: "center", gap: "0.35rem" }}
          >
            <span>{data.streak}d</span>
            {data.streak > 0 && <Flame size={20} className="streak-flame active" />}
          </motion.div>
          <div className="kpi-sub">{data.streak > 0 ? "On fire — keep it going" : "Complete 1 task to ignite"}</div>
        </div>
        <div className="kpi">
          <div className="kpi-top">
            <span>{t("kpi_active_hours")}</span>
            <Clock size={15} />
          </div>
          <div className="kpi-val" style={{ fontSize: "1.15rem", marginTop: "0.55rem" }}>
            {fmtHour(data.profile.wake)}
          </div>
          <div className="kpi-sub">until {fmtHour(data.profile.sleep)} IST</div>
        </div>
      </div>

      <div className="grid-main">
        <div className="stack">
          <section className="hero">
            <div className="hero-eyebrow">
              <Zap size={13} />
              <span>{data.profile.name ? `${data.profile.name}, ${t("hero_eyebrow")}` : t("hero_eyebrow")}</span>
            </div>
            <AnimatePresence mode="wait" initial={false}>
              <motion.div
                key={first ? `hero-${first.id}` : "hero-empty"}
                initial={{ opacity: 0, y: 18, scale: 0.98 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, x: -32, scale: 0.96 }}
                transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
              >
                <h2>{first ? first.steps?.[0] || first.title : t("hero_empty")}</h2>
                {first && (
                  <div className="hero-badges">
                    <span className="hero-badge">{first.title}</span>
                    {first.due && <span className="hero-badge">Due {fmtDue(first.due)}</span>}
                  </div>
                )}
              </motion.div>
            </AnimatePresence>
            <div className="actions" style={{ marginTop: 0 }}>
              {first && (
                <button
                  type="button"
                  className="btn"
                  onClick={async () => {
                    try {
                      await api(`/api/tasks/${first.id}/done`, "POST");
                      showToast("Done! Nice momentum.", "ok");
                      await refresh();
                    } catch (e) {
                      showToast(e.message, "err");
                    }
                  }}
                >
                  <Check size={15} /> {t("btn_mark_done")}
                </button>
              )}
              {first && (
                <button
                  type="button"
                  className="btn ghost"
                  onClick={async () => {
                    try {
                      await api(`/api/tasks/${first.id}/reschedule`, "POST", { due: plusMinutesIST(30) });
                      showToast("Snoozed 30 minutes", "ok");
                      await refresh();
                    } catch (e) {
                      showToast(e.message, "err");
                    }
                  }}
                >
                  <Clock size={15} /> {t("btn_snooze")}
                </button>
              )}
              <button type="button" className="btn ghost" onClick={() => goTab("chat")}>
                <MessageSquare size={15} /> {t("btn_open_assistant")}
              </button>
            </div>
          </section>

          <AnimatePresence>
            {sprintSec > 0 && (
              <motion.section
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: -6 }}
                className="card sprint-card"
              >
                <div className="sprint-head">
                  <div>
                    <strong>Focus sprint in progress</strong>
                    <small style={{ display: "block" }}>Phone down. Finish just the first tiny step.</small>
                  </div>
                  <div className="timer">{sprintText}</div>
                  <button
                    type="button"
                    className="btn ghost sm"
                    onClick={async () => {
                      await api("/api/sprint/stop", "POST");
                      showToast("Sprint stopped");
                      await refresh();
                    }}
                  >
                    Stop
                  </button>
                </div>
                <div className="bar-track">
                  <div className="bar-fill" style={{ width: `${Math.min(100, (sprintSec / 600) * 100)}%` }} />
                </div>
              </motion.section>
            )}
          </AnimatePresence>

          {data.draft && (
            <section className="card draft-card">
              <h3>Pending draft awaiting approval</h3>
              <small>To: {data.draft.recipient || "your contact"}</small>
              <div className="draft-body">{data.draft.body}</div>
              <div className="actions">
                <button
                  type="button"
                  className="btn sun sm"
                  onClick={async () => {
                    try {
                      await api("/api/draft/decision", "POST", { message: "yes" });
                      showToast("Draft approved!", "ok");
                      await refresh();
                      goTab("chat");
                    } catch (e) {
                      showToast(e.message, "err");
                    }
                  }}
                >
                  Approve &amp; get link
                </button>
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={async () => {
                    try {
                      await api("/api/draft/decision", "POST", { message: "no" });
                      showToast("Draft discarded", "ok");
                      await refresh();
                    } catch (e) {
                      showToast(e.message, "err");
                    }
                  }}
                >
                  Discard
                </button>
              </div>
            </section>
          )}

          <section className="card">
            <div className="card-head">
              <h3 className="card-title">{t("up_next")}</h3>
              <button type="button" className="btn ghost sm" onClick={() => goTab("tasks")}>
                {t("btn_view_all")} <ArrowRight size={13} />
              </button>
            </div>
            {!nextTasks.length ? (
              <p className="empty-state" style={{ padding: "0.75rem 0" }}>
                {first ? "No other tasks queued right now." : "Add a task to build your queue."}
              </p>
            ) : (
              <AnimatePresence initial={false}>
                {nextTasks.map((task) => (
                  <motion.div
                    key={task.id}
                    layout
                    initial={{ opacity: 0, y: 12 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, x: -24, height: 0, paddingTop: 0, paddingBottom: 0, margin: 0, overflow: "hidden" }}
                    transition={{ duration: 0.28, ease: [0.22, 1, 0.36, 1] }}
                    className="mini-task"
                  >
                    <div style={{ minWidth: 0 }}>
                      <strong style={{ fontSize: "0.9rem" }}>{task.title}</strong>
                      {task.due && <small style={{ display: "block" }}>Due {fmtDue(task.due)}</small>}
                    </div>
                    <button
                      type="button"
                      className="btn soft sm"
                      onClick={async () => {
                        try {
                          await api(`/api/tasks/${task.id}/done`, "POST");
                          showToast("Task completed!", "ok");
                          await refresh();
                        } catch (e) {
                          showToast(e.message, "err");
                        }
                      }}
                    >
                      <Check size={13} /> {t("btn_done")}
                    </button>
                  </motion.div>
                ))}
              </AnimatePresence>
            )}
          </section>
        </div>

        <div className="stack">
          <section className="card">
            <div className="card-head" style={{ marginBottom: "0.35rem" }}>
              <h3 className="card-title">{t("weekly_momentum")}</h3>
              <small style={{ display: "inline-flex", alignItems: "center", gap: "0.25rem" }}>
                <Flame size={13} className={data.streak > 0 ? "streak-flame active" : "streak-flame"} />
                {data.streak}-day streak
              </small>
            </div>
            <small>{data.recap}</small>
            <div className="week" role="img" aria-label={`Finished per day: ${data.week.join(", ")}`}>
              {data.week.map((n, i) => {
                const d = new Date(now);
                d.setDate(now.getDate() - (6 - i));
                const h = n === 0 ? 5 : Math.max(16, (n / maxWeek) * 86);
                return (
                  <div key={i} className="day-col" title={`${n} task${n === 1 ? "" : "s"}`}>
                    <motion.span
                      key={`cnt-${i}-${n}`}
                      initial={{ opacity: 0, y: 4 }}
                      animate={{ opacity: n > 0 ? 1 : 0, y: 0 }}
                      transition={{ duration: 0.25 }}
                      style={{ fontSize: "0.7rem", fontWeight: 700, color: "#141414", lineHeight: 1 }}
                    >
                      {n}
                    </motion.span>
                    <motion.div
                      className={`day-bar${n === 0 ? " empty" : ""}`}
                      initial={{ height: "5px" }}
                      animate={{ height: n === 0 ? "5px" : `${h}%` }}
                      transition={{ type: "spring", stiffness: 210, damping: 22, delay: i * 0.03 }}
                    />
                    <span className="day-lbl">{DAYS[d.getDay()]}</span>
                  </div>
                );
              })}
            </div>
            {data.skip_hour !== null && data.skip_hour !== undefined && (
              <div className="tip-box">
                You often postpone around <strong>{fmtHour(data.skip_hour)}</strong>. Try scheduling high-effort work earlier.
              </div>
            )}
          </section>

          <section className="card">
            <h3 className="card-title" style={{ marginBottom: "0.35rem" }}>{t("quick_shortcuts")}</h3>
            <small>Jump straight into any workflow without WhatsApp.</small>
            <div className="actions">
              <button type="button" className="btn soft sm" onClick={() => goTab("chat")}>
                <Paperclip size={13} /> Upload bill / PDF
              </button>
              <button type="button" className="btn soft sm" onClick={() => goTab("notes")}>
                <Search size={13} /> Search memory
              </button>
              <button type="button" className="btn soft sm" onClick={() => goTab("profile")}>
                <Users size={13} /> Buddy &amp; calls
              </button>
            </div>
          </section>
        </div>
      </div>
    </>
  );
}

function TasksView({ tasks, refresh, showToast, onBreakDown }) {
  const [title, setTitle] = useState("");
  const [due, setDue] = useState("");
  const [steps, setSteps] = useState("");
  const [filter, setFilter] = useState("all");
  const [saving, setSaving] = useState(false);
  const [openId, setOpenId] = useState(null);
  const [panel, setPanel] = useState(null);
  const [panelVal, setPanelVal] = useState("");

  const visible = useMemo(() => {
    if (filter === "due") return tasks.filter((t) => Boolean(t.due));
    if (filter === "nodue") return tasks.filter((t) => !t.due);
    return tasks;
  }, [tasks, filter]);

  async function addTask(e) {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      await api("/api/tasks", "POST", {
        title: title.trim(),
        due: toISTIso(due),
        steps: steps
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      });
      setTitle("");
      setDue("");
      setSteps("");
      showToast("Task added!", "ok");
      await refresh();
    } catch (err) {
      showToast(err.message, "err");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack">
      <form className="card" onSubmit={addTask}>
        <h3>Add a task</h3>
        <div className="row" style={{ marginTop: "0.5rem" }}>
          <input
            type="text"
            maxLength={200}
            placeholder="e.g., Pay electricity bill"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
          <input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Due date and time" />
        </div>
        <input
          type="text"
          maxLength={400}
          placeholder="Optional steps separated by commas"
          value={steps}
          onChange={(e) => setSteps(e.target.value)}
          style={{ marginTop: "0.55rem" }}
        />
        <div className="actions">
          <button type="submit" className="btn" disabled={saving}>
            <Plus size={15} /> {saving ? "Adding…" : "Add task"}
          </button>
          <button
            type="button"
            className="btn soft"
            onClick={() => {
              if (!title.trim()) return;
              onBreakDown(title.trim());
              setTitle("");
            }}
          >
            <Sparkles size={15} /> Break it down with AI
          </button>
        </div>
      </form>

      <div>
        <div className="filters">
          {[
            ["all", `All (${tasks.length})`],
            ["due", "Scheduled"],
            ["nodue", "Unscheduled"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`filter-pill${filter === id ? " active" : ""}`}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="stack" style={{ gap: "0.65rem" }}>
          {!visible.length ? (
            <div className="card empty-state">No tasks match this filter.</div>
          ) : (
            <AnimatePresence initial={false}>
              {visible.map((t) => {
                const expanded = openId === t.id;
                return (
                  <motion.div
                    key={t.id}
                    layout
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.97 }}
                    className="card task-card"
                  >
                    <div className="task-top">
                      <button
                        type="button"
                        className="task-title"
                        onClick={() => {
                          setOpenId(expanded ? null : t.id);
                          setPanel(null);
                        }}
                      >
                        <strong>{t.title}</strong>
                        <small>{t.due ? `Due ${fmtDue(t.due)}` : "Click to view steps"}</small>
                      </button>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={async () => {
                          try {
                            await api(`/api/tasks/${t.id}/done`, "POST");
                            showToast("Task completed!", "ok");
                            await refresh();
                          } catch (e) {
                            showToast(e.message, "err");
                          }
                        }}
                      >
                        <Check size={14} /> Done
                      </button>
                    </div>

                    <AnimatePresence initial={false}>
                      {expanded && (
                        <motion.div
                          initial={{ opacity: 0, height: 0 }}
                          animate={{ opacity: 1, height: "auto" }}
                          exit={{ opacity: 0, height: 0 }}
                          style={{ overflow: "hidden" }}
                        >
                          <ol className="steps">
                            {(t.steps || []).map((s, idx) => (
                              <li key={idx}>{s}</li>
                            ))}
                          </ol>
                          <div className="actions">
                            <button
                              type="button"
                              className="btn soft sm"
                              onClick={() => {
                                setPanel({ id: t.id, mode: "shrink" });
                                setPanelVal("");
                              }}
                            >
                              Shrink (2m step)
                            </button>
                            <button
                              type="button"
                              className="btn soft sm"
                              onClick={() => {
                                setPanel({ id: t.id, mode: "reschedule" });
                                setPanelVal("");
                              }}
                            >
                              Reschedule
                            </button>
                            {t.due && (
                              <button
                                type="button"
                                className="btn ghost sm"
                                onClick={async () => {
                                  try {
                                    const out = await api(`/api/tasks/${t.id}/calendar`);
                                    window.open(out.url, "_blank", "noopener,noreferrer");
                                  } catch (e) {
                                    showToast(e.message, "err");
                                  }
                                }}
                              >
                                <Calendar size={14} /> Calendar
                              </button>
                            )}
                          </div>

                          {panel?.id === t.id && (
                            <form
                              className="inline-panel"
                              onSubmit={async (e) => {
                                e.preventDefault();
                                try {
                                  if (panel.mode === "shrink") {
                                    await api(`/api/tasks/${t.id}/shrink`, "POST", { first_step: panelVal });
                                    showToast("Added 2-minute step", "ok");
                                  } else {
                                    await api(`/api/tasks/${t.id}/reschedule`, "POST", { due: toISTIso(panelVal) });
                                    showToast("Task rescheduled", "ok");
                                  }
                                  setPanel(null);
                                  await refresh();
                                } catch (err) {
                                  showToast(err.message, "err");
                                }
                              }}
                            >
                              <input
                                type={panel.mode === "shrink" ? "text" : "datetime-local"}
                                placeholder={panel.mode === "shrink" ? "Tiny 2-minute first step…" : ""}
                                value={panelVal}
                                onChange={(e) => setPanelVal(e.target.value)}
                                required
                              />
                              <button type="submit" className="btn sun sm">
                                Save
                              </button>
                            </form>
                          )}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          )}
        </div>
      </div>
    </div>
  );
}

function ChatView({ draft, defaultLang = "en-IN", whatsappUrl = "", whatsappLinked = false, whatsappPhone = "", refresh, showToast, queuedPrompt, clearQueuedPrompt }) {
  const [messages, setMessages] = useState([]);
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [recording, setRecording] = useState(false);
  const [playingIdx, setPlayingIdx] = useState(null);
  const logRef = useRef(null);
  const recorderRef = useRef(null);
  const chunksRef = useRef([]);
  const audioRef = useRef(null);

  const stopAudio = useCallback(() => {
    if (audioRef.current) {
      audioRef.current.pause();
      audioRef.current = null;
    }
    setPlayingIdx(null);
  }, []);

  useEffect(() => () => stopAudio(), [stopAudio]);

  const playTTS = useCallback(
    async (text, language, idx) => {
      if (playingIdx === idx) {
        stopAudio();
        return;
      }
      stopAudio();
      setPlayingIdx(idx);
      try {
        const res = await fetch("/api/voice/speak", {
          method: "POST",
          headers: {
            Authorization: "Bearer " + getToken(),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ text: text.slice(0, 1400), language: language || defaultLang }),
        });
        if (!res.ok) throw new Error("Voice synthesis failed.");
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const audio = new Audio(url);
        audioRef.current = audio;
        audio.onended = () => {
          URL.revokeObjectURL(url);
          setPlayingIdx(null);
        };
        audio.onerror = () => {
          URL.revokeObjectURL(url);
          setPlayingIdx(null);
        };
        await audio.play();
      } catch (e) {
        setPlayingIdx(null);
        showToast(e.message, "err");
      }
    },
    [playingIdx, showToast, stopAudio]
  );

  async function toggleMic() {
    if (recording && recorderRef.current) {
      recorderRef.current.stop();
      setRecording(false);
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      showToast("Microphone recording isn't supported in this browser.", "err");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mime = MediaRecorder.isTypeSupported("audio/webm") ? "audio/webm" : "audio/mp4";
      const rec = new MediaRecorder(stream, { mimeType: mime });
      chunksRef.current = [];
      rec.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };
      rec.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: mime });
        if (blob.size < 200) {
          showToast("Recording too short — try again.", "err");
          return;
        }
        setBusy(true);
        const fd = new FormData();
        fd.append("file", blob, mime === "audio/webm" ? "voice.webm" : "voice.mp4");
        try {
          const r = await api("/api/voice/chat", "POST", fd, true);
          let replyIdx = 0;
          setMessages((m) => {
            replyIdx = m.length + 1;
            return [
              ...m,
              { role: "user", content: `🎤 ${r.transcript}` },
              { role: "assistant", content: r.reply, language: r.language },
            ];
          });
          await refresh();
          playTTS(r.reply, r.language, replyIdx);
        } catch (err) {
          showToast(err.message, "err");
        } finally {
          setBusy(false);
        }
      };
      recorderRef.current = rec;
      rec.start();
      setRecording(true);
      showToast("Listening… tap stop when done");
    } catch {
      showToast("Microphone permission denied.", "err");
    }
  }

  useEffect(() => {
    api("/api/history")
      .then((d) => {
        if (!d.messages?.length) {
          setMessages([
            {
              role: "assistant",
              content: "Hi! Tell me a task, make an excuse, ask for a draft, or attach a bill photo/PDF.",
            },
          ]);
        } else {
          setMessages(d.messages);
        }
      })
      .catch((e) => showToast(e.message, "err"));
  }, [showToast]);

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [messages, busy]);

  const sendMessage = useCallback(
    async (text) => {
      if (!text.trim() || busy) return;
      setMessages((m) => [...m, { role: "user", content: text }]);
      setBusy(true);
      try {
        const r = await api("/api/chat", "POST", { message: text });
        setMessages((m) => [...m, { role: "assistant", content: r.reply }]);
        await refresh();
      } catch (e) {
        showToast(e.message, "err");
      } finally {
        setBusy(false);
      }
    },
    [busy, refresh, showToast]
  );

  useEffect(() => {
    if (queuedPrompt && !busy) {
      const p = queuedPrompt;
      clearQueuedPrompt();
      sendMessage(p);
    }
  }, [queuedPrompt, busy, clearQueuedPrompt, sendMessage]);

  async function onUpload(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    setMessages((m) => [...m, { role: "user", content: `📎 Uploaded ${file.name}` }]);
    setBusy(true);
    const fd = new FormData();
    fd.append("file", file);
    try {
      const r = await api("/api/upload", "POST", fd, true);
      setMessages((m) => [...m, { role: "assistant", content: r.reply }]);
      showToast("Document processed!", "ok");
      await refresh();
    } catch (err) {
      showToast(err.message, "err");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card chat-card">
      {whatsappUrl && (
        <div className="wa-connect-bar">
          <div>
            <strong style={{ fontSize: "0.86rem", display: "block" }}>
              {whatsappLinked ? `Connected to WhatsApp (+${whatsappPhone})` : "Connect with WhatsApp"}
            </strong>
            <small>
              {whatsappLinked
                ? "Chat, send voice notes, or share bills on WhatsApp — everything stays synced here."
                : "Message the Lock In bot on WhatsApp for voice notes, bill scans & automatic nudges."}
            </small>
          </div>
          <a
            href={whatsappUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="btn sm wa-btn"
          >
            <MessageSquare size={14} /> Open WhatsApp
          </a>
        </div>
      )}
      <div ref={logRef} className="chat-log" role="log" aria-live="polite">
        {messages.map((m, i) => (
          <motion.div
            key={i}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            className={`bubble ${m.role === "user" ? "user" : "assistant"}`}
          >
            <div>{linkify(m.content)}</div>
            {m.role !== "user" && (
              <button
                type="button"
                className="bubble-audio-btn"
                onClick={() => playTTS(m.content, m.language || defaultLang, i)}
              >
                {playingIdx === i ? <Square size={11} /> : <Volume2 size={12} />}
                <span>{playingIdx === i ? "Stop" : "Listen"}</span>
              </button>
            )}
          </motion.div>
        ))}
        {busy && (
          <div className="bubble assistant typing" aria-label="Thinking">
            <span />
            <span />
            <span />
          </div>
        )}
      </div>

      {draft && (
        <div className="card draft-card" style={{ margin: "0 0 0.65rem", padding: "0.85rem" }}>
          <small>Pending draft · To: {draft.recipient || "your contact"}</small>
          <div className="draft-body">{draft.body}</div>
          <div className="actions" style={{ marginTop: "0.45rem" }}>
            <button
              type="button"
              className="btn sun sm"
              onClick={async () => {
                try {
                  const r = await api("/api/draft/decision", "POST", { message: "yes" });
                  setMessages((m) => [...m, { role: "assistant", content: r.reply }]);
                  await refresh();
                } catch (e) {
                  showToast(e.message, "err");
                }
              }}
            >
              Approve
            </button>
            <button
              type="button"
              className="btn ghost sm"
              onClick={async () => {
                try {
                  const r = await api("/api/draft/decision", "POST", { message: "no" });
                  setMessages((m) => [...m, { role: "assistant", content: r.reply }]);
                  await refresh();
                } catch (e) {
                  showToast(e.message, "err");
                }
              }}
            >
              Discard
            </button>
          </div>
        </div>
      )}

      <div className="prompts">
        {[
          "List my open tasks",
          "I'm feeling stuck right now",
          "कल बिजली का बिल भरना है",
        ].map((q) => (
          <button key={q} type="button" className="prompt-chip" onClick={() => sendMessage(q)}>
            {q}
          </button>
        ))}
      </div>

      <form
        className="composer"
        onSubmit={(e) => {
          e.preventDefault();
          const t = input.trim();
          if (!t) return;
          setInput("");
          sendMessage(t);
        }}
      >
        <label className="btn soft file-btn" title="Upload bill or notice (JPG, PNG, PDF)" style={{ margin: 0 }}>
          <Paperclip size={16} />
          <input type="file" accept=".jpg,.jpeg,.png,.pdf,image/jpeg,image/png,application/pdf" onChange={onUpload} />
        </label>
        <button
          type="button"
          className={`btn soft mic-btn${recording ? " recording" : ""}`}
          title={recording ? "Stop recording" : "Speak to assistant (STT)"}
          aria-label={recording ? "Stop recording" : "Record voice message"}
          disabled={busy}
          onClick={toggleMic}
        >
          {recording ? <Square size={15} /> : <Mic size={16} />}
        </button>
        <input
          type="text"
          maxLength={4000}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Message the assistant in any language…"
          required
        />
        <button type="submit" className="btn" disabled={busy}>
          <Send size={15} /> Send
        </button>
      </form>
    </div>
  );
}

function NotesView({ showToast }) {
  const [text, setText] = useState("");
  const [savedMsg, setSavedMsg] = useState("");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState(null);
  const [busy, setBusy] = useState(false);

  return (
    <div className="grid-2">
      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          try {
            const r = await api("/api/notes", "POST", { text });
            if (r.ok) {
              setText("");
              setSavedMsg("Saved to memory ✓");
              showToast("Note saved!", "ok");
              setTimeout(() => setSavedMsg(""), 3500);
            } else {
              showToast("Couldn't save embedding right now", "err");
            }
          } catch (err) {
            showToast(err.message, "err");
          } finally {
            setBusy(false);
          }
        }}
      >
        <h3>Save to memory</h3>
        <small>Notes &amp; preferences stored with Supabase pgvector embeddings.</small>
        <textarea
          rows={5}
          maxLength={4000}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="e.g., I focus best from 9–11 AM; WiFi router password is under the desk"
          required
          style={{ marginTop: "0.7rem" }}
        />
        <div className="actions">
          <button type="submit" className="btn" disabled={busy}>
            Save note
          </button>
          {savedMsg && <span className="status-ok">{savedMsg}</span>}
        </div>
      </form>

      <form
        className="card"
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            const r = await api("/api/notes/search", "POST", { question: query });
            setResults(r.notes || []);
          } catch (err) {
            showToast(err.message, "err");
          }
        }}
      >
        <h3>Search memory</h3>
        <small>Ask in natural language across saved notes, bills, and task history.</small>
        <div className="row" style={{ marginTop: "0.7rem" }}>
          <input
            type="text"
            maxLength={500}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="When is my electricity bill due?"
            required
          />
          <button type="submit" className="btn" style={{ flex: "0 0 auto" }}>
            <Search size={15} /> Search
          </button>
        </div>
        {results !== null && (
          <div style={{ marginTop: "0.75rem" }}>
            {!results.length ? (
              <p className="empty-state" style={{ padding: "1rem 0" }}>
                No matching notes found.
              </p>
            ) : (
              results.map((n, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 5 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: i * 0.04 }}
                  className="note-result"
                >
                  {n}
                </motion.div>
              ))
            )}
          </div>
        )}
      </form>
    </div>
  );
}

function ProfileView({ data, refresh, showToast, notifPerm, soundOn, setSoundOn, enableNotifications }) {
  const [editing, setEditing] = useState(!data.profile.name);
  const [form, setForm] = useState(data.profile);
  const [saving, setSaving] = useState(false);
  const [savedOk, setSavedOk] = useState(false);
  const [formErr, setFormErr] = useState("");
  const [buddyCode, setBuddyCode] = useState("");
  const [confirmWipe, setConfirmWipe] = useState(false);
  const [editingAcct, setEditingAcct] = useState(false);
  const [acctForm, setAcctForm] = useState({
    email: data.account?.email || "",
    current_password: "",
    new_password: "",
  });
  const [acctBusy, setAcctBusy] = useState(false);
  const [acctErr, setAcctErr] = useState("");

  useEffect(() => {
    setForm(data.profile);
  }, [data.profile]);

  return (
    <div className="grid-2">
      <div className="stack">
        <AnimatePresence mode="wait">
          {!editing ? (
            <motion.section
              key="card"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              className="card"
            >
              <div className="profile-head">
                <div className="avatar lg">{initials(data.profile.name)}</div>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <strong style={{ fontSize: "1.12rem", display: "block" }}>
                    {data.profile.name || "Your profile"}
                  </strong>
                  <small>
                    Active {fmtHour(data.profile.wake)} – {fmtHour(data.profile.sleep)} IST · morning plan at{" "}
                    {fmtHour(data.profile.wake)} ·{" "}
                    {(data.languages || []).find((l) => l.code === (data.profile.lang || "en-IN"))?.name || "English"}
                  </small>
                </div>
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => {
                    setSavedOk(false);
                    setEditing(true);
                  }}
                >
                  Edit
                </button>
              </div>
              <p className="about">{data.profile.about || "Add a short note about what you're working on."}</p>
              <div style={{ marginTop: "1rem", paddingTop: "0.85rem", borderTop: "1.5px solid #141414" }}>
                <strong style={{ fontSize: "0.78rem", textTransform: "uppercase", letterSpacing: "0.06em", color: "#525252" }}>
                  Account details
                </strong>
                <div className="xp-rule">
                  <span>Email</span>
                  <strong>{data.account?.email || "Not set (WhatsApp login)"}</strong>
                </div>
                <div className="xp-rule">
                  <span>WhatsApp</span>
                  <strong>
                    {data.account?.whatsapp_linked ? `+${data.account.user_id}` : "Not linked"}
                  </strong>
                </div>
                <div className="xp-rule">
                  <span>Account ID</span>
                  <strong style={{ fontSize: "0.82rem", fontFamily: "monospace" }}>
                    {data.account?.user_id || "—"}
                  </strong>
                </div>
                <div className="xp-rule">
                  <span>Language</span>
                  <strong>
                    {(() => {
                      const l = (data.languages || []).find((x) => x.code === (data.profile.lang || "en-IN"));
                      return l ? `${l.name} (${l.native})` : "English";
                    })()}
                  </strong>
                </div>
                <div className="xp-rule">
                  <span>Active hours</span>
                  <strong>
                    {fmtHour(data.profile.wake)} – {fmtHour(data.profile.sleep)} IST
                  </strong>
                </div>
                {data.account?.created && (
                  <div className="xp-rule">
                    <span>Member since</span>
                    <strong>{new Date(data.account.created).toLocaleDateString()}</strong>
                  </div>
                )}
                {!editingAcct ? (
                  <div className="actions" style={{ marginTop: "0.75rem" }}>
                    <button
                      type="button"
                      className="btn soft sm"
                      onClick={() => {
                        setAcctForm({
                          email: data.account?.email || "",
                          current_password: "",
                          new_password: "",
                        });
                        setAcctErr("");
                        setEditingAcct(true);
                      }}
                    >
                      {data.account?.email ? "Edit email / password" : "Set email & password"}
                    </button>
                  </div>
                ) : (
                  <form
                    style={{ marginTop: "0.85rem", paddingTop: "0.8rem", borderTop: "1.5px dashed rgba(20,20,20,0.2)" }}
                    onSubmit={async (e) => {
                      e.preventDefault();
                      setAcctBusy(true);
                      setAcctErr("");
                      try {
                        await api("/api/account", "PUT", acctForm);
                        await refresh();
                        setEditingAcct(false);
                        setAcctForm({ email: "", current_password: "", new_password: "" });
                        showToast("Account details updated!", "ok");
                      } catch (err) {
                        setAcctErr(err.message);
                      } finally {
                        setAcctBusy(false);
                      }
                    }}
                  >
                    <label>
                      Email
                      <input
                        type="email"
                        maxLength={120}
                        placeholder="you@example.com"
                        value={acctForm.email}
                        onChange={(e) => setAcctForm({ ...acctForm, email: e.target.value })}
                        required={!data.account?.email}
                      />
                    </label>
                    {data.account?.email && (
                      <label>
                        Current password
                        <input
                          type="password"
                          maxLength={128}
                          placeholder="Required to save changes"
                          value={acctForm.current_password}
                          onChange={(e) => setAcctForm({ ...acctForm, current_password: e.target.value })}
                          required
                        />
                      </label>
                    )}
                    <label>
                      New password {data.account?.email ? <small>(leave blank to keep current)</small> : ""}
                      <input
                        type="password"
                        minLength={acctForm.new_password ? 6 : 0}
                        maxLength={128}
                        placeholder="At least 6 characters"
                        value={acctForm.new_password}
                        onChange={(e) => setAcctForm({ ...acctForm, new_password: e.target.value })}
                        required={!data.account?.email}
                      />
                    </label>
                    {acctErr && <div className="auth-err">{acctErr}</div>}
                    <div className="actions">
                      <button type="submit" className="btn sun sm" disabled={acctBusy}>
                        {acctBusy ? "Saving…" : "Save account"}
                      </button>
                      <button type="button" className="btn ghost sm" onClick={() => setEditingAcct(false)}>
                        Cancel
                      </button>
                    </div>
                  </form>
                )}
              </div>
              {savedOk && (
                <p className="status-ok" style={{ marginTop: "0.75rem", display: "flex", alignItems: "center", gap: "0.3rem" }}>
                  <CheckCircle2 size={15} /> Profile saved
                </p>
              )}
            </motion.section>
          ) : (
            <motion.form
              key="form"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -6 }}
              className="card"
              onSubmit={async (e) => {
                e.preventDefault();
                setSaving(true);
                setFormErr("");
                try {
                  await api("/api/profile", "PUT", {
                    name: form.name,
                    about: form.about,
                    wake: Number(form.wake),
                    sleep: Number(form.sleep),
                    lang: form.lang || "en-IN",
                  });
                  await refresh();
                  setEditing(false);
                  setSavedOk(true);
                  showToast("Profile saved ✓", "ok");
                  setTimeout(() => setSavedOk(false), 4000);
                } catch (err) {
                  setFormErr(err.message);
                } finally {
                  setSaving(false);
                }
              }}
            >
              <h3>Edit profile</h3>
              <label>
                Name
                <input maxLength={60} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </label>
              <label>
                About you
                <textarea
                  maxLength={500}
                  rows={3}
                  value={form.about}
                  onChange={(e) => setForm({ ...form, about: e.target.value })}
                  placeholder="Final exams in May, I focus best in the morning"
                />
              </label>
              <label>
                Preferred language (15 Indian languages)
                <select
                  value={form.lang || "en-IN"}
                  onChange={(e) => setForm({ ...form, lang: e.target.value })}
                >
                  {(data.languages || []).map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.name} — {l.native}
                    </option>
                  ))}
                </select>
              </label>
              <div className="row">
                <label>
                  Morning plan hour (0–23)
                  <input
                    type="number"
                    min={0}
                    max={23}
                    required
                    value={form.wake}
                    onChange={(e) => setForm({ ...form, wake: e.target.value })}
                  />
                </label>
                <label>
                  Quiet after hour (1–24)
                  <input
                    type="number"
                    min={1}
                    max={24}
                    required
                    value={form.sleep}
                    onChange={(e) => setForm({ ...form, sleep: e.target.value })}
                  />
                </label>
              </div>
              <div className="actions">
                <button type="submit" className="btn" disabled={saving}>
                  {saving ? "Saving…" : "Save profile"}
                </button>
                <button type="button" className="btn ghost" onClick={() => setEditing(false)}>
                  <X size={14} /> Cancel
                </button>
                {formErr && <span className="status-err">{formErr}</span>}
              </div>
            </motion.form>
          )}
        </AnimatePresence>

        <section className="card">
          <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", marginBottom: "0.25rem" }}>
            <Trash2 size={15} />
            <h3 style={{ margin: 0 }}>Danger zone</h3>
          </div>
          <small>Deletes all your tasks, history, notes, drafts, profile, buddy links, and call settings.</small>
          <div className="actions">
            {!confirmWipe ? (
              <button type="button" className="btn danger sm" onClick={() => setConfirmWipe(true)}>
                Delete my data
              </button>
            ) : (
              <>
                <button
                  type="button"
                  className="btn danger sm"
                  onClick={async () => {
                    try {
                      await api("/api/me", "DELETE");
                      setConfirmWipe(false);
                      showToast("All your data was deleted.", "ok");
                      await refresh();
                    } catch (e) {
                      showToast(e.message, "err");
                    }
                  }}
                >
                  Yes, delete everything
                </button>
                <button type="button" className="btn ghost sm" onClick={() => setConfirmWipe(false)}>
                  Cancel
                </button>
              </>
            )}
          </div>
        </section>
      </div>

      <div className="stack">
        <section className="card">
          <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", marginBottom: "0.25rem" }}>
            <Users size={16} />
            <h3 style={{ margin: 0 }}>Accountability buddy</h3>
          </div>
          <small>Opt-in only. Your buddy sees tasks you're 2+ hours late on.</small>
          <div style={{ marginTop: "0.6rem" }}>
            {data.buddy.has_buddy ? (
              <span className="status-ok">Linked with an accountability buddy.</span>
            ) : data.buddy.code ? (
              <>
                <small style={{ display: "block" }}>Share this command: accept {data.buddy.code}</small>
                <div className="code-box">
                  <span>{data.buddy.code}</span>
                  <button
                    type="button"
                    className="btn soft sm"
                    onClick={() => {
                      navigator.clipboard?.writeText(`accept ${data.buddy.code}`);
                      showToast("Copied buddy command", "ok");
                    }}
                  >
                    <Copy size={13} /> Copy
                  </button>
                </div>
              </>
            ) : (
              <small>No buddy linked yet.</small>
            )}
          </div>
          <div className="actions">
            <button
              type="button"
              className="btn soft sm"
              onClick={async () => {
                try {
                  await api("/api/buddy/create", "POST");
                  showToast("Buddy code generated!", "ok");
                  await refresh();
                } catch (e) {
                  showToast(e.message, "err");
                }
              }}
            >
              Generate code
            </button>
            {(data.buddy.has_buddy || data.buddy.code || data.buddy.helping > 0) && (
              <button
                type="button"
                className="btn danger sm"
                onClick={async () => {
                  try {
                    await api("/api/buddy/stop", "POST");
                    showToast("Buddy link removed", "ok");
                    await refresh();
                  } catch (e) {
                    showToast(e.message, "err");
                  }
                }}
              >
                Stop buddy
              </button>
            )}
          </div>
          <form
            className="inline-panel"
            onSubmit={async (e) => {
              e.preventDefault();
              try {
                const r = await api("/api/buddy/accept", "POST", { code: buddyCode });
                setBuddyCode("");
                showToast(r.reply, r.reply.includes("now") ? "ok" : "err");
                await refresh();
              } catch (err) {
                showToast(err.message, "err");
              }
            }}
          >
            <input
              type="text"
              maxLength={16}
              value={buddyCode}
              onChange={(e) => setBuddyCode(e.target.value)}
              placeholder="Friend's buddy code"
              required
            />
            <button type="submit" className="btn sm">
              Accept
            </button>
          </form>
        </section>

        <section className="card">
          <div className="switch-row">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
                <Bell size={15} />
                <h3 style={{ margin: 0 }}>Desktop notifications &amp; sound</h3>
              </div>
              <small>
                {notifPerm === "granted"
                  ? "Enabled · pops up with sound even when this tab is minimized."
                  : notifPerm === "denied"
                  ? "Blocked by browser · allow notifications in site settings."
                  : notifPerm === "unsupported"
                  ? "Not supported in this browser."
                  : "Click enable to get popups + chime for due reminders and sprints."}
              </small>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={soundOn}
              aria-label="Toggle notification sound"
              className={`switch${soundOn ? " on" : ""}`}
              onClick={() => {
                setSoundOn(!soundOn);
                showToast(!soundOn ? "Alert sound ON" : "Alert sound muted");
              }}
            >
              <motion.span
                className="knob"
                layout
                transition={{ type: "spring", stiffness: 520, damping: 32 }}
                style={{ marginLeft: soundOn ? "auto" : 0 }}
              />
            </button>
          </div>
          <div className="actions">
            {notifPerm !== "granted" && notifPerm !== "unsupported" && (
              <button type="button" className="btn sun sm" onClick={enableNotifications}>
                Enable popups
              </button>
            )}
            <button
              type="button"
              className="btn soft sm"
              onClick={() => {
                sendDesktopAlert("Test Lock In Reminder", "This is how your reminders will pop up with sound!", { sound: soundOn });
                showToast("Test notification sent!", "ok");
              }}
            >
              Test notification &amp; sound
            </button>
          </div>
        </section>

        <section className="card">
          <div className="switch-row">
            <div>
              <div style={{ display: "flex", alignItems: "center", gap: "0.45rem" }}>
                <Phone size={15} />
                <h3 style={{ margin: 0 }}>Nudge calls (Twilio)</h3>
              </div>
              <small>
                {data.calls.configured
                  ? data.calls.enabled
                    ? "Calls ON · max 1/day during your active hours."
                    : "Calls OFF · turn on for overdue call nudges."
                  : "TWILIO_FROM isn't configured on the server yet."}
              </small>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={data.calls.enabled}
              aria-label="Toggle nudge calls"
              className={`switch${data.calls.enabled ? " on" : ""}`}
              onClick={async () => {
                try {
                  const r = await api("/api/calls", "POST", { enabled: !data.calls.enabled });
                  showToast(r.reply, "ok");
                  await refresh();
                } catch (e) {
                  showToast(e.message, "err");
                }
              }}
            >
              <motion.span
                className="knob"
                layout
                transition={{ type: "spring", stiffness: 520, damping: 32 }}
                style={{ marginLeft: data.calls.enabled ? "auto" : 0 }}
              />
            </button>
          </div>
        </section>
      </div>
    </div>
  );
}

const HORIZON_OPTIONS = [
  { id: "daily", label: "Daily", defaultDays: 1, presets: [1] },
  { id: "short", label: "Short-term", defaultDays: 7, presets: [7, 14, 30] },
  { id: "long", label: "Long-term", defaultDays: 90, presets: [60, 90, 180, 365] },
];

function GoalsView({ goals, refresh, showToast }) {
  const [title, setTitle] = useState("");
  const [horizon, setHorizon] = useState("short");
  const [duration, setDuration] = useState(7);
  const [filter, setFilter] = useState("all");
  const [saving, setSaving] = useState(false);

  const visible = useMemo(() => {
    if (filter === "all") return goals;
    return goals.filter((g) => g.horizon === filter);
  }, [goals, filter]);

  const currentOpt = HORIZON_OPTIONS.find((h) => h.id === horizon) || HORIZON_OPTIONS[1];

  async function addGoal(e) {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      await api("/api/goals", "POST", {
        title: title.trim(),
        horizon,
        duration_days: Math.max(1, Number(duration) || 1),
      });
      setTitle("");
      showToast("Goal created!", "ok");
      await refresh();
    } catch (err) {
      showToast(err.message, "err");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="stack">
      <form className="card" onSubmit={addGoal}>
        <h3>Set a new goal</h3>
        <small>Pick a timeframe and duration — check in daily to fill the progress bar.</small>

        <div className="horizon-pills" style={{ marginTop: "0.75rem" }}>
          {HORIZON_OPTIONS.map((opt) => (
            <button
              key={opt.id}
              type="button"
              className={`horizon-pill${horizon === opt.id ? " active" : ""}`}
              onClick={() => {
                setHorizon(opt.id);
                setDuration(opt.defaultDays);
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="row" style={{ marginTop: "0.75rem" }}>
          <input
            type="text"
            maxLength={200}
            placeholder={
              horizon === "daily"
                ? "e.g., Study 2 GRE quant sets"
                : horizon === "short"
                ? "e.g., Finish placement resume & apply to 10 roles"
                : "e.g., Score 325+ on GRE"
            }
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            required
          />
          <input
            type="number"
            min={1}
            max={3650}
            value={duration}
            onChange={(e) => setDuration(e.target.value)}
            aria-label="Duration in days"
            style={{ maxWidth: "9rem" }}
          />
        </div>

        <div className="actions" style={{ marginTop: "0.65rem" }}>
          {currentOpt.presets.map((d) => (
            <button
              key={d}
              type="button"
              className={`filter-pill${Number(duration) === d ? " active" : ""}`}
              onClick={() => setDuration(d)}
            >
              {d} {d === 1 ? "day" : "days"}
            </button>
          ))}
          <button type="submit" className="btn" disabled={saving} style={{ marginLeft: "auto" }}>
            <Target size={15} /> {saving ? "Saving…" : "Create goal"}
          </button>
        </div>
      </form>

      <div>
        <div className="filters">
          {[
            ["all", `All (${goals.length})`],
            ["daily", "Daily"],
            ["short", "Short-term"],
            ["long", "Long-term"],
          ].map(([id, label]) => (
            <button
              key={id}
              type="button"
              className={`filter-pill${filter === id ? " active" : ""}`}
              onClick={() => setFilter(id)}
            >
              {label}
            </button>
          ))}
        </div>

        {!visible.length ? (
          <div className="card empty-state">No goals here yet. Set one above to start tracking momentum.</div>
        ) : (
          <div className="grid-2">
            <AnimatePresence initial={false}>
              {visible.map((g) => {
                const pct = Math.min(100, Math.round((g.progress / Math.max(1, g.duration_days)) * 100));
                return (
                  <motion.div
                    key={g.id}
                    layout
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.96 }}
                    className={`card goal-card${g.done ? " done" : ""}`}
                  >
                    <div className="goal-top">
                      <div style={{ minWidth: 0 }}>
                        <span className={`goal-tag ${g.horizon}`}>
                          {g.horizon === "daily" ? "Daily" : g.horizon === "short" ? "Short-term" : "Long-term"}
                        </span>
                        <h3 style={{ margin: 0 }}>{g.title}</h3>
                      </div>
                      <button
                        type="button"
                        className="btn ghost sm"
                        aria-label="Delete goal"
                        onClick={async () => {
                          try {
                            await api(`/api/goals/${g.id}`, "DELETE");
                            showToast("Goal deleted");
                            await refresh();
                          } catch (e) {
                            showToast(e.message, "err");
                          }
                        }}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>

                    <div className="goal-meta">
                      <span>
                        {g.progress} / {g.duration_days} {g.duration_days === 1 ? "day" : "days"} ({pct}%)
                      </span>
                      {g.target_date && <span>Target: {g.target_date}</span>}
                    </div>
                    <div className="bar-track" style={{ marginTop: 0 }}>
                      <motion.div
                        className="bar-fill"
                        initial={{ width: 0 }}
                        animate={{ width: `${pct}%` }}
                        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
                      />
                    </div>

                    <div className="actions" style={{ marginTop: "0.45rem" }}>
                      {!g.done ? (
                        <>
                          <button
                            type="button"
                            className="btn sun sm"
                            onClick={async () => {
                              try {
                                await api(`/api/goals/${g.id}/checkin`, "POST", { delta: 1 });
                                showToast("Progress checked in!", "ok");
                                await refresh();
                              } catch (e) {
                                showToast(e.message, "err");
                              }
                            }}
                          >
                            <Check size={14} /> Check in +1
                          </button>
                          <button
                            type="button"
                            className="btn soft sm"
                            onClick={async () => {
                              try {
                                await api(`/api/goals/${g.id}/done`, "POST");
                                showToast("Goal completed!", "ok");
                                await refresh();
                              } catch (e) {
                                showToast(e.message, "err");
                              }
                            }}
                          >
                            Mark complete
                          </button>
                        </>
                      ) : (
                        <span className="status-ok" style={{ display: "inline-flex", alignItems: "center", gap: "0.3rem" }}>
                          <CheckCircle2 size={15} /> Completed
                        </span>
                      )}
                    </div>
                  </motion.div>
                );
              })}
            </AnimatePresence>
          </div>
        )}
      </div>
    </div>
  );
}

function FriendsView({ showToast, refreshParent }) {
  const [boardData, setBoardData] = useState(null);
  const [codeInput, setCodeInput] = useState("");
  const [busy, setBusy] = useState(false);

  const loadFriends = useCallback(async () => {
    const d = await api("/api/friends");
    setBoardData(d);
    return d;
  }, []);

  useEffect(() => {
    loadFriends().catch((e) => showToast(e.message, "err"));
  }, [loadFriends, showToast]);

  if (!boardData) {
    return <div className="card empty-state">Loading friends &amp; streaks…</div>;
  }

  return (
    <div className="grid-main">
      <div className="stack">
        <section className="card">
          <div className="card-head">
            <h3 className="card-title">
              <Flame size={16} /> Streak leaderboard
            </h3>
            <small>{boardData.leaderboard.length} people</small>
          </div>
          {boardData.leaderboard.map((person, idx) => (
            <motion.div
              key={person.ref}
              layout
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: idx * 0.04 }}
              className={`leader-row${person.is_me ? " me" : ""}`}
            >
              <div className={`rank-num${idx === 0 ? " top" : ""}`}>{idx + 1}</div>
              <div className="avatar">{initials(person.name)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong style={{ display: "block", fontSize: "0.94rem" }}>
                  {person.name} {person.is_me ? "(You)" : ""}
                </strong>
                {person.about && (
                  <small style={{ display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                    {person.about}
                  </small>
                )}
              </div>
              <div className="leader-stats">
                <span className="stat-chip">
                  <Flame size={13} className={person.streak > 0 ? "streak-flame active" : "streak-flame"} /> {person.streak}d
                </span>
                <span className="stat-chip">{person.week_done} done</span>
                <span className="stat-chip">{person.active_goals} goals</span>
                {!person.is_me && (
                  <button
                    type="button"
                    className="btn ghost sm"
                    aria-label={`Remove ${person.name}`}
                    onClick={async () => {
                      try {
                        const d = await api(`/api/friends/${person.ref}`, "DELETE");
                        setBoardData(d);
                        showToast("Friend removed");
                        await refreshParent();
                      } catch (e) {
                        showToast(e.message, "err");
                      }
                    }}
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
            </motion.div>
          ))}
        </section>
      </div>

      <div className="stack">
        <section className="invite-banner">
          <strong style={{ fontSize: "1rem", display: "block" }}>Your friend code</strong>
          <small style={{ color: "rgba(26,22,8,0.72)" }}>
            Share this so friends can add you and compare streaks (private tasks &amp; notes stay hidden).
          </small>
          <div className="invite-code">
            <span>{boardData.code}</span>
            <button
              type="button"
              className="btn sm"
              style={{ background: "#171408", color: "#fff" }}
              onClick={() => {
                navigator.clipboard?.writeText(boardData.code);
                showToast("Friend code copied!", "ok");
              }}
            >
              <Copy size={13} /> Copy
            </button>
          </div>
        </section>

        <form
          className="card"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!codeInput.trim()) return;
            setBusy(true);
            try {
              const d = await api("/api/friends/add", "POST", { code: codeInput.trim() });
              setBoardData(d);
              setCodeInput("");
              showToast("Friend added! You can now see each other's streak.", "ok");
              await refreshParent();
            } catch (err) {
              showToast(err.message, "err");
            } finally {
              setBusy(false);
            }
          }}
        >
          <h3 className="card-title">
            <UserPlus size={16} /> Add a friend
          </h3>
          <small>Enter a friend's `SP-XXXXXX` code to link up.</small>
          <div className="row" style={{ marginTop: "0.7rem" }}>
            <input
              type="text"
              maxLength={24}
              placeholder="e.g., SP-A1B2C3"
              value={codeInput}
              onChange={(e) => setCodeInput(e.target.value)}
              required
            />
            <button type="submit" className="btn" disabled={busy} style={{ flex: "0 0 auto" }}>
              {busy ? "Adding…" : "Add"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function MiniCalendar({ tasks, goals }) {
  const today = useMemo(() => new Date(), []);
  const pad = (n) => String(n).padStart(2, "0");
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayKey = keyOf(today);

  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [selected, setSelected] = useState(todayKey);

  const taskMap = useMemo(() => {
    const m = {};
    tasks.forEach((t) => {
      if (!t.due) return;
      const k = t.due.slice(0, 10);
      (m[k] ||= []).push(t);
    });
    return m;
  }, [tasks]);

  const goalMap = useMemo(() => {
    const m = {};
    goals.forEach((g) => {
      if (!g.target_date || g.done) return;
      const k = g.target_date.slice(0, 10);
      (m[k] ||= []).push(g);
    });
    return m;
  }, [goals]);

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const monthLabel = cursor.toLocaleString([], { month: "long", year: "numeric" });
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();

  const cells = [];
  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push({ date: new Date(year, month - 1, prevMonthDays - i), muted: true });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ date: new Date(year, month, d), muted: false });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ date: new Date(year, month + 1, cells.length - firstDow - daysInMonth + 1), muted: true });
  }

  const selTasks = taskMap[selected] || [];
  const selGoals = goalMap[selected] || [];

  return (
    <section className="card">
      <div className="cal-head">
        <strong>{monthLabel}</strong>
        <div className="cal-nav">
          <button
            type="button"
            aria-label="Previous month"
            onClick={() => setCursor(new Date(year, month - 1, 1))}
          >
            <ChevronLeft size={14} />
          </button>
          <button
            type="button"
            aria-label="Next month"
            onClick={() => setCursor(new Date(year, month + 1, 1))}
          >
            <ChevronRight size={14} />
          </button>
        </div>
      </div>

      <div className="cal-grid">
        {["S", "M", "T", "W", "T", "F", "S"].map((d, i) => (
          <div key={i} className="cal-dow">
            {d}
          </div>
        ))}
        {cells.map(({ date, muted }) => {
          const k = keyOf(date);
          const hasTask = Boolean(taskMap[k]?.length);
          const hasGoal = Boolean(goalMap[k]?.length);
          const cls = [
            "cal-day",
            muted ? "muted" : "",
            k === todayKey ? "today" : "",
            k === selected ? "selected" : "",
          ]
            .filter(Boolean)
            .join(" ");
          return (
            <button key={k} type="button" className={cls} onClick={() => setSelected(k)}>
              <span>{date.getDate()}</span>
              <span className="cal-dots">
                {hasTask && <span className="cal-dot task" />}
                {hasGoal && <span className="cal-dot goal" />}
              </span>
            </button>
          );
        })}
      </div>

      <div className="cal-legend">
        <span>
          <i className="cal-dot task" style={{ display: "inline-block" }} /> Task due
        </span>
        <span>
          <i className="cal-dot goal" style={{ display: "inline-block" }} /> Goal target
        </span>
      </div>

      <div className="cal-agenda">
        <small style={{ fontWeight: 700 }}>
          {selected === todayKey ? "Today" : selected}
        </small>
        {!selTasks.length && !selGoals.length ? (
          <small>Nothing scheduled.</small>
        ) : (
          <>
            {selTasks.map((t) => (
              <div key={`t-${t.id}`} className="cal-item">
                <i className="cal-dot task" style={{ width: 6, height: 6, flexShrink: 0 }} />
                <span>{t.title}</span>
              </div>
            ))}
            {selGoals.map((g) => (
              <div key={`g-${g.id}`} className="cal-item">
                <i className="cal-dot goal" style={{ width: 6, height: 6, flexShrink: 0 }} />
                <span>Goal: {g.title}</span>
              </div>
            ))}
          </>
        )}
      </div>
    </section>
  );
}

function LeagueView({ showToast }) {
  const [league, setLeague] = useState(null);

  useEffect(() => {
    api("/api/league")
      .then(setLeague)
      .catch((e) => showToast(e.message, "err"));
  }, [showToast]);

  if (!league) {
    return <div className="card empty-state">Loading weekly league…</div>;
  }

  const pct = Math.min(
    100,
    Math.round(((league.my_xp - league.tier.min) / Math.max(1, league.tier.max - league.tier.min)) * 100)
  );

  return (
    <div className="grid-main">
      <div className="stack">
        <section className="card">
          <div className="card-head">
            <h3 className="card-title">
              <Trophy size={16} /> {league.tier.name} League Standings
            </h3>
            <small>Resets in {league.days_left} {league.days_left === 1 ? "day" : "days"}</small>
          </div>

          {league.entries.map((entry, idx) => (
            <motion.div
              key={entry.ref}
              layout
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ delay: idx * 0.03 }}
              className={`leader-row${entry.is_me ? " me" : ""}`}
            >
              <div className={`rank-num${entry.rank <= 3 ? " top" : ""}`}>{entry.rank}</div>
              <div className="avatar">{initials(entry.name)}</div>
              <div style={{ flex: 1, minWidth: 0 }}>
                <strong style={{ display: "block", fontSize: "0.92rem" }}>
                  {entry.name} {entry.is_me ? "(You)" : ""}
                  {entry.is_bot && <span className="bot-badge">BOT</span>}
                </strong>
                <small style={{ display: "block", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {entry.tagline}
                </small>
              </div>
              <div className="leader-stats">
                <span className="stat-chip">{entry.xp} XP</span>
                <span className="stat-chip">
                  <Flame size={12} className={entry.streak > 0 ? "streak-flame active" : "streak-flame"} /> {entry.streak}d
                </span>
                {entry.zone === "promote" && <span className="zone-pill promote">↑ Top 3</span>}
                {entry.zone === "demote" && <span className="zone-pill demote">↓ Drop zone</span>}
              </div>
            </motion.div>
          ))}
        </section>
      </div>

      <div className="stack">
        <section className="league-hero">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "0.5rem" }}>
            <strong style={{ fontSize: "1.2rem" }}>{league.tier.name} Tier</strong>
            <span className="stat-chip" style={{ background: "rgba(255,255,255,0.14)", border: 0, color: "#fff" }}>
              {league.my_xp} XP
            </span>
          </div>
          <small style={{ display: "block", marginTop: "0.3rem" }}>
            {Math.max(0, league.tier.max - league.my_xp)} XP to reach the next tier milestone
          </small>
          <div className="bar-track" style={{ background: "rgba(255,255,255,0.16)" }}>
            <motion.div
              className="bar-fill"
              initial={{ width: 0 }}
              animate={{ width: `${pct}%` }}
              transition={{ duration: 0.5, ease: [0.22, 1, 0.36, 1] }}
            />
          </div>
          <div className="tier-strip">
            {league.tiers.map((t) => (
              <span key={t.name} className={`tier-chip${t.name === league.tier.name ? " active" : ""}`}>
                {t.name}
              </span>
            ))}
          </div>
        </section>

        <section className="card">
          <h3 className="card-title" style={{ marginBottom: "0.5rem" }}>How to earn XP</h3>
          <div className="xp-rule">
            <span>Complete a task (last 7 days)</span>
            <span className="xp-val">+15 XP</span>
          </div>
          <div className="xp-rule">
            <span>Active streak day</span>
            <span className="xp-val">+10 XP</span>
          </div>
          <div className="xp-rule">
            <span>Finish a goal</span>
            <span className="xp-val">+20 XP</span>
          </div>
          <div className="xp-rule">
            <span>Daily goal check-in</span>
            <span className="xp-val">+5 XP</span>
          </div>
        </section>
      </div>
    </div>
  );
}

function CalendarView({ tasks, goals, profile, refresh, showToast }) {
  const today = useMemo(() => new Date(), []);
  const pad = (n) => String(n).padStart(2, "0");
  const keyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayKey = keyOf(today);

  const [cursor, setCursor] = useState(() => new Date(today.getFullYear(), today.getMonth(), 1));
  const [expandedDay, setExpandedDay] = useState(null);
  const [addingHour, setAddingHour] = useState(null);
  const [newTitle, setNewTitle] = useState("");
  const [saving, setSaving] = useState(false);

  const taskMap = useMemo(() => {
    const m = {};
    tasks.forEach((t) => {
      if (!t.due) return;
      const k = t.due.slice(0, 10);
      (m[k] ||= []).push(t);
    });
    return m;
  }, [tasks]);

  const goalMap = useMemo(() => {
    const m = {};
    goals.forEach((g) => {
      if (!g.target_date || g.done) return;
      const k = g.target_date.slice(0, 10);
      (m[k] ||= []).push(g);
    });
    return m;
  }, [goals]);

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const monthLabel = cursor.toLocaleString([], { month: "long", year: "numeric" });
  const firstDow = new Date(year, month, 1).getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const prevMonthDays = new Date(year, month, 0).getDate();

  const cells = [];
  for (let i = firstDow - 1; i >= 0; i--) {
    cells.push({ date: new Date(year, month - 1, prevMonthDays - i), muted: true });
  }
  for (let d = 1; d <= daysInMonth; d++) {
    cells.push({ date: new Date(year, month, d), muted: false });
  }
  while (cells.length % 7 !== 0) {
    cells.push({ date: new Date(year, month + 1, cells.length - firstDow - daysInMonth + 1), muted: true });
  }

  const dayTasks = expandedDay ? taskMap[expandedDay] || [] : [];
  const dayGoals = expandedDay ? goalMap[expandedDay] || [] : [];
  const hourOf = (iso) => {
    const match = iso && iso.match(/T(\d{2}):/);
    return match ? Number(match[1]) : 9;
  };

  async function addAtHour(e, dayKey, hour) {
    e.preventDefault();
    if (!newTitle.trim()) return;
    setSaving(true);
    try {
      const due = `${dayKey}T${pad(hour)}:00:00+05:30`;
      await api("/api/tasks", "POST", { title: newTitle.trim(), due, steps: [newTitle.trim()] });
      setNewTitle("");
      setAddingHour(null);
      showToast(`Scheduled for ${fmtHour(hour)}!`, "ok");
      await refresh();
    } catch (err) {
      showToast(err.message, "err");
    } finally {
      setSaving(false);
    }
  }

  const wake = profile?.wake ?? 8;
  const sleep = profile?.sleep ?? 22;

  return (
    <div className="stack">
      <AnimatePresence mode="wait">
        {!expandedDay ? (
          <motion.section
            key="month"
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="card"
          >
            <div className="cal-head" style={{ marginBottom: "0.9rem" }}>
              <div>
                <strong style={{ fontSize: "1.1rem" }}>{monthLabel}</strong>
                <small style={{ display: "block" }}>Click any date to open its 24-hour planner</small>
              </div>
              <div className="header-actions">
                <button
                  type="button"
                  className="btn ghost sm"
                  onClick={() => {
                    setCursor(new Date(today.getFullYear(), today.getMonth(), 1));
                    setExpandedDay(todayKey);
                  }}
                >
                  Today (24h)
                </button>
                <div className="cal-nav">
                  <button type="button" aria-label="Previous month" onClick={() => setCursor(new Date(year, month - 1, 1))}>
                    <ChevronLeft size={15} />
                  </button>
                  <button type="button" aria-label="Next month" onClick={() => setCursor(new Date(year, month + 1, 1))}>
                    <ChevronRight size={15} />
                  </button>
                </div>
              </div>
            </div>

            <div className="cal-full-grid" style={{ marginBottom: "0.35rem" }}>
              {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map((d) => (
                <div key={d} className="cal-dow" style={{ textAlign: "center" }}>
                  {d}
                </div>
              ))}
            </div>

            <div className="cal-full-grid">
              {cells.map(({ date, muted }) => {
                const k = keyOf(date);
                const dTasks = taskMap[k] || [];
                const dGoals = goalMap[k] || [];
                const cls = ["cal-full-cell", muted ? "muted" : "", k === todayKey ? "today" : ""].filter(Boolean).join(" ");
                return (
                  <button
                    key={k}
                    type="button"
                    className={cls}
                    onClick={() => {
                      setExpandedDay(k);
                      setAddingHour(null);
                    }}
                  >
                    <span className="cal-cell-num">{date.getDate()}</span>
                    {dTasks.slice(0, 2).map((t) => (
                      <span key={`t-${t.id}`} className="cal-pill">
                        {t.title}
                      </span>
                    ))}
                    {dGoals.slice(0, 1).map((g) => (
                      <span key={`g-${g.id}`} className="cal-pill goal">
                        {g.title}
                      </span>
                    ))}
                    {dTasks.length + dGoals.length > 3 && (
                      <small style={{ fontSize: "0.66rem" }}>+{dTasks.length + dGoals.length - 3} more</small>
                    )}
                  </button>
                );
              })}
            </div>
          </motion.section>
        ) : (
          <motion.section
            key={`day-${expandedDay}`}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className="card"
          >
            <div className="cal-head" style={{ marginBottom: "0.85rem" }}>
              <div>
                <strong style={{ fontSize: "1.12rem" }}>
                  {expandedDay === todayKey ? `Today · ${expandedDay}` : expandedDay}
                </strong>
                <small style={{ display: "block" }}>
                  24-hour planner · click any hour slot to schedule a task
                </small>
              </div>
              <button
                type="button"
                className="btn ghost sm"
                onClick={() => {
                  setExpandedDay(null);
                  setAddingHour(null);
                }}
              >
                <ChevronLeft size={14} /> Back to month
              </button>
            </div>

            {dayGoals.length > 0 && (
              <div className="actions" style={{ marginTop: 0, marginBottom: "0.85rem" }}>
                {dayGoals.map((g) => (
                  <span key={g.id} className="cal-pill goal" style={{ fontSize: "0.78rem", padding: "0.28rem 0.65rem" }}>
                    Goal target: {g.title}
                  </span>
                ))}
              </div>
            )}

            <div className="day-planner">
              {Array.from({ length: 24 }, (_, hour) => {
                const quiet = hour < wake || hour >= sleep;
                const slotTasks = dayTasks.filter((t) => hourOf(t.due) === hour);
                const isAdding = addingHour === hour;
                return (
                  <div key={hour} className={`hour-row${quiet ? " quiet" : ""}`}>
                    <div className="hour-label">{fmtHour(hour)}</div>
                    <div
                      className="hour-body"
                      onClick={() => {
                        if (!isAdding) {
                          setAddingHour(hour);
                          setNewTitle("");
                        }
                      }}
                    >
                      {slotTasks.map((t) => (
                        <div key={t.id} className="hour-task" onClick={(e) => e.stopPropagation()}>
                          <span>{t.title}</span>
                          <button
                            type="button"
                            className="btn sm"
                            style={{ padding: "0.2rem 0.55rem", fontSize: "0.74rem" }}
                            onClick={async () => {
                              try {
                                await api(`/api/tasks/${t.id}/done`, "POST");
                                showToast("Task completed!", "ok");
                                await refresh();
                              } catch (err) {
                                showToast(err.message, "err");
                              }
                            }}
                          >
                            <Check size={12} /> Done
                          </button>
                        </div>
                      ))}

                      {isAdding ? (
                        <form
                          className="hour-add-form"
                          onClick={(e) => e.stopPropagation()}
                          onSubmit={(e) => addAtHour(e, expandedDay, hour)}
                        >
                          <input
                            type="text"
                            maxLength={200}
                            autoFocus
                            placeholder={`Plan for ${fmtHour(hour)}…`}
                            value={newTitle}
                            onChange={(e) => setNewTitle(e.target.value)}
                            required
                          />
                          <button type="submit" className="btn sun sm" disabled={saving}>
                            Save
                          </button>
                          <button
                            type="button"
                            className="btn ghost sm"
                            onClick={() => setAddingHour(null)}
                          >
                            <X size={13} />
                          </button>
                        </form>
                      ) : (
                        !slotTasks.length && (
                          <small style={{ opacity: 0.45, fontSize: "0.75rem" }}>
                            {quiet ? "Quiet hour · click to plan" : "+ Plan this hour"}
                          </small>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </motion.section>
        )}
      </AnimatePresence>
    </div>
  );
}

function extractYouTubeId(url = "") {
  const m = String(url).match(
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/|live\/)|youtu\.be\/)([A-Za-z0-9_-]{11})/
  );
  return m ? m[1] : null;
}

function FocusView({ quote, sprintSec, sprintText, soundOn, refresh, showToast }) {
  const [desc, setDesc] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [plan, setPlan] = useState(null); // { need, prompt, suggested_minutes, first_step }
  const [ytUrl, setYtUrl] = useState("");
  const [ytEmbedId, setYtEmbedId] = useState(null);
  const [pdfUrl, setPdfUrl] = useState(null);
  const [pdfName, setPdfName] = useState("");
  const [pdfSummary, setPdfSummary] = useState("");
  const [duration, setDuration] = useState(25);
  const [activeTopic, setActiveTopic] = useState("");
  const [totalSec, setTotalSec] = useState(25 * 60);
  const [busyPdf, setBusyPdf] = useState(false);

  useEffect(() => {
    return () => {
      if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    };
  }, [pdfUrl]);

  async function startSession(mins, topicText = "") {
    try {
      await api("/api/focus/start", "POST", { duration_minutes: mins, topic: topicText });
      setTotalSec(mins * 60);
      setActiveTopic(topicText || `${mins}-minute focus session`);
      showToast(`Locked in for ${mins} minutes!`, "ok");
      await refresh();
    } catch (e) {
      showToast(e.message, "err");
    }
  }

  async function analyzeFocus(e) {
    e.preventDefault();
    if (!desc.trim()) return;
    setAnalyzing(true);
    setPlan(null);
    setYtUrl("");
    setYtEmbedId(null);
    setPdfSummary("");
    try {
      const res = await api("/api/focus/analyze", "POST", { description: desc.trim() });
      setPlan(res);
      setDuration(res.suggested_minutes || 25);
    } catch (err) {
      showToast(err.message, "err");
    } finally {
      setAnalyzing(false);
    }
  }

  async function handlePdfPick(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = "";
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    setPdfUrl(URL.createObjectURL(file));
    setPdfName(file.name);
    setPdfSummary("");
    showToast(`Loaded ${file.name}`, "ok");
  }

  async function summarizePdf(fileInputEl) {
    const file = fileInputEl?.files?.[0];
    if (!file) return;
    setBusyPdf(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const r = await api("/api/upload", "POST", fd, true);
      setPdfSummary(r.reply);
      showToast("PDF analyzed & saved to Memory!", "ok");
    } catch (e) {
      showToast(e.message, "err");
    } finally {
      setBusyPdf(false);
    }
  }

  const progressPct = totalSec > 0 ? Math.min(100, (sprintSec / totalSec) * 100) : 0;

  return (
    <div className="stack">
      {quote && (
        <section className="focus-quote-bar">
          <Sparkles size={18} style={{ flexShrink: 0 }} />
          <p>"{quote}"</p>
        </section>
      )}

      {sprintSec > 0 ? (
        <section className="focus-stage">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "1rem", flexWrap: "wrap" }}>
            <div>
              <span className="goal-tag daily">Active Focus Session</span>
              <h2 style={{ margin: "0.35rem 0 0" }}>{activeTopic || "Locked in"}</h2>
              {plan?.first_step && <small style={{ display: "block", marginTop: "0.2rem" }}>First step: {plan.first_step}</small>}
            </div>
            <div style={{ textAlign: "right" }}>
              <div className="focus-timer-big">{sprintText}</div>
              <div className="actions" style={{ justifyContent: "flex-end", marginTop: "0.65rem" }}>
                <button
                  type="button"
                  className="btn danger sm"
                  onClick={async () => {
                    await api("/api/sprint/stop", "POST");
                    showToast("Focus session ended");
                    await refresh();
                  }}
                >
                  Stop session
                </button>
              </div>
            </div>
          </div>

          <div className="bar-track" style={{ marginTop: "1rem", height: "0.65rem" }}>
            <div className="bar-fill" style={{ width: `${progressPct}%` }} />
          </div>

          <FocusMonitor soundOn={soundOn} showToast={showToast} />

          {ytEmbedId && (
            <div className="embed-frame">
              <iframe
                src={`https://www.youtube-nocookie.com/embed/${ytEmbedId}?rel=0`}
                title="YouTube study video"
                referrerPolicy="strict-origin-when-cross-origin"
                allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
                allowFullScreen
              />
            </div>
          )}

          {pdfUrl && (
            <div>
              <small style={{ display: "block", marginTop: "0.85rem", fontWeight: 700 }}>Reading: {pdfName}</small>
              <iframe className="pdf-frame" src={pdfUrl} title="Focus PDF reader" />
            </div>
          )}

          {pdfSummary && (
            <div className="agent-prompt-box">
              <strong>AI Study Summary</strong>
              <p style={{ marginTop: "0.35rem", whiteSpace: "pre-wrap" }}>{pdfSummary}</p>
            </div>
          )}
        </section>
      ) : (
        <div className="grid-2">
          <section className="card">
            <h3>Quick Start</h3>
            <small>Jump straight into a distraction-free timer with zero setup.</small>
            <div className="quick-grid">
              {[
                [10, "Quick win"],
                [25, "Pomodoro"],
                [45, "Deep work"],
                [60, "Full lock in"],
              ].map(([mins, label]) => (
                <button
                  key={mins}
                  type="button"
                  className={`btn quick-btn ${mins === 25 ? "sun" : "ghost"}`}
                  onClick={() => startSession(mins, `${label} (${mins}m)`)}
                >
                  <span>{mins}m</span>
                  <small>{label}</small>
                </button>
              ))}
            </div>
          </section>

          <section className="card">
            <h3>Describe what you're focusing on</h3>
            <small>
              The agent understands your intent — it asks for a YouTube link only for YouTube, or a PDF only for books/notes.
            </small>
            <form onSubmit={analyzeFocus} style={{ marginTop: "0.75rem" }}>
              <textarea
                rows={3}
                maxLength={1000}
                placeholder='e.g. "Study graph algorithms from YouTube" or "Read Chapter 3 of my OS textbook PDF" or "Finish my resume"'
                value={desc}
                onChange={(e) => setDesc(e.target.value)}
                required
              />
              <div className="actions">
                <button type="submit" className="btn" disabled={analyzing}>
                  <Sparkles size={15} /> {analyzing ? "Thinking…" : "Set up with AI"}
                </button>
              </div>
            </form>

            {plan && (
              <div className="agent-prompt-box">
                <strong style={{ display: "block", marginBottom: "0.25rem" }}>{plan.prompt}</strong>
                <small style={{ display: "block" }}>Suggested first step: {plan.first_step}</small>

                {plan.need === "youtube" && (
                  <div style={{ marginTop: "0.7rem" }}>
                    <input
                      type="url"
                      placeholder="https://www.youtube.com/watch?v=..."
                      value={ytUrl}
                      onChange={(e) => {
                        setYtUrl(e.target.value);
                        setYtEmbedId(extractYouTubeId(e.target.value));
                      }}
                    />
                    {ytUrl && !ytEmbedId && (
                      <small style={{ color: "#b91c1c", display: "block", marginTop: "0.25rem" }}>
                        Paste a valid youtube.com or youtu.be video URL.
                      </small>
                    )}
                  </div>
                )}

                {plan.need === "pdf" && (
                  <div style={{ marginTop: "0.7rem" }}>
                    <div className="actions" style={{ marginTop: 0 }}>
                      <label className="btn soft file-btn" style={{ margin: 0 }}>
                        <Paperclip size={14} /> {pdfName || "Choose PDF file"}
                        <input
                          type="file"
                          accept=".pdf,application/pdf"
                          onChange={(e) => {
                            handlePdfPick(e);
                            summarizePdf(e.target);
                          }}
                        />
                      </label>
                      {busyPdf && <small>Parsing PDF with Document AI…</small>}
                    </div>
                  </div>
                )}

                <div className="actions" style={{ marginTop: "0.85rem" }}>
                  <input
                    type="number"
                    min={1}
                    max={180}
                    value={duration}
                    onChange={(e) => setDuration(e.target.value)}
                    style={{ width: "5.2rem", margin: 0 }}
                    aria-label="Session duration in minutes"
                  />
                  <small>minutes</small>
                  <button
                    type="button"
                    className="btn sun"
                    style={{ marginLeft: "auto" }}
                    onClick={() => startSession(Math.max(1, Number(duration) || 25), desc.trim())}
                  >
                    <Crosshair size={15} /> Start Focus Session
                  </button>
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
