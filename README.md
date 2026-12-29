# Lock In

A multilingual **WhatsApp + Web** accountability agent that turns everyday tasks into a 2-minute first step, helps you focus with smart sessions and an on-device vision monitor, tracks goals/streaks, and keeps you moving with friends, weekly leagues, and background Web Push reminders.

Built for the **Sarvam Year-End Hackathon 2026** (*Stop Procrastinating* track).

---

## What's Built

### WhatsApp Voice & Text Agent
- **15 major Indian languages** (including code-mixed speech) using Sarvam `saaras:v4` (STT), `bulbul:v4-flash` (TTS), `mayura:v1` (Translation), and `sarvam-105b` (LLM)
- **LangGraph agent (`sarvam-105b`)** with tool calling: `add_task`, `list_tasks`, `complete_task`, `reschedule_task`, `shrink_task`, `calendar_link`, `save_note`, `search_notes`, `draft_message`
- **Smart reminders vs. tasks:** simple reminders confirm the exact time and fire crisp `Reminder: <title>` nudges (15s scheduler loop); bigger/avoided tasks break down into 3 concrete steps
- **Bill / notice photo & PDF parsing** via Sarvam Document AI → turns uploads into dated tasks (isolated with `UNTRUSTED_TOOLS`)
- **Draft & approve:** drafts WhatsApp/email messages and waits for explicit `yes` / `no` before returning a clickable `wa.me` / `mailto:` link
- **RAG memory** over notes, uploaded documents, and task history using `embeddinggemma-2` + Supabase `pgvector`
- **Anti-procrastination loop:** excuse handling (shrinks to a 2-min step), skip-hour detection, morning plans with **ZenQuotes daily motivational quotes**, and per-user quiet hours
- **Extras:** 10-minute focus sprints (`start`/`focus`), weekly recap (`recap`), opt-in accountability buddy (`buddy` / `accept <code>` / `stop buddy`), and opt-in Twilio nudge calls (`call me on` / `call me off`, press `1` to start or `2` to snooze)

### Standalone Web App (`Lock In` React Dashboard)
Served directly by FastAPI at `/dashboard` (built with **React 19 + Vite 6 + Framer Motion + Lucide Icons** in a crisp **Neo-Brutalist Yellow + Blue + Soft Coral** theme with custom Lock In logo, favicon, and oversized outlined custom cursors):
- **Login & Sign Up:** secure email/password auth (`hashlib.scrypt` + random salt, 7-day signed Bearer tokens, auto-redirect on expiry) **or** direct WhatsApp magic links (`/dashboard#<token>`). Optionally link your WhatsApp number on signup to auto-sync tasks and receive an instant **WhatsApp welcome message** (falls back to the `hello_world` template outside Meta's 24h window).
- **Overview:** Animated Focus Hero (smooth slide/fade swap on **Mark done**), live sprint card, KPI cards with **animated fire streak**, **Daily motivation** quote card (ZenQuotes API), spring-animated **Weekly Momentum** chart with numeric counts, smoothly collapsing **Up next** queue, and skip-hour insight
- **Focus Session:**
  - Daily motivational quote banner on top
  - **Quick Start** timers (`10m`, `25m`, `45m`, `60m`)
  - **Smart AI setup (`POST /api/focus/analyze`):** asks for a **YouTube link** *only* for YouTube (embeds player inline) or a **PDF** *only* for books/notes (opens inline PDF reader + Sarvam Document AI summary)
  - **On-Device Vision Focus Monitor (`MediaPipe Face Landmarker`):** 100% private in-browser head-pose (3D landmarks) + eye-gaze blendshapes, auto-calibration, live `Yaw` / `Pitch` / `Eye gaze %`, 2.5s debounce, urgent wake-up chime, and bold full-screen shaking alert modal (auto-dismisses when you look back!)
- **Tasks:** Quick add (+ *Break it down with AI*), Scheduled/Unscheduled filters, expandable step cards, inline 2-minute Shrink, Reschedule, Google Calendar link, and Mark Done
- **Calendar & 24-Hour Planner:** Dedicated month grid with task & goal pills; click **any day** to expand into an interactive **24-hour (`12 AM` – `11 PM`) hour-by-hour planner** (highlights active vs. quiet hours and lets you schedule tasks right into any hour slot)
- **Goals:** **Daily / Short-term / Long-term** goals with preset/custom durations, target dates, animated progress bars, check-ins, and completion tracking
- **Weekly League:** Bronze → Silver → Gold → Platinum → Diamond tiers, real weekly XP scoring, **9 competitive bots** + real friends, Top 3 promotion / drop zones
- **Friends & Streaks:** Shareable `SP-XXXXXX` friend codes, bidirectional add/remove, and privacy-safe streak leaderboard
- **Assistant:** Direct LangGraph chat, **Connect with WhatsApp** quick bar, **live mic recording (STT via `saaras:v4`)**, **Listen playback (TTS via `bulbul:v4-flash`)**, bill/PDF upload, quick prompt chips, and inline draft approval
- **Memory:** Save and semantically search notes in Supabase `pgvector`
- **Profile & Settings:** Profile summary card with inline edit confirmation, **Account details** (email, WhatsApp link, account ID, language, active hours, member since) + **Edit email / password** (or *Set email & password* for WhatsApp-only users), custom **Neo-Brutalist 15-language dropdown** (also in the **top header** on every tab!), accountability buddy, Twilio calls toggle, **Desktop Notifications + Sound + Background Web Push** controls, and `Delete my data`

### Full 15 Indian Languages (UI + Voice + Agent)
Selecting a language in the **top header dropdown** translates the UI via **Sarvam Mayura (`mayura:v1`) `/translate`**, cached in memory on the server and in `localStorage` in the browser:
`en-IN` English · `hi-IN` Hindi (हिन्दी) · `bn-IN` Bengali (বাংলা) · `mr-IN` Marathi (मराठी) · `te-IN` Telugu (తెలుగు) · `ta-IN` Tamil (தமிழ்) · `gu-IN` Gujarati (ગુજરાતી) · `ur-IN` Urdu (اردو) · `kn-IN` Kannada (ಕನ್ನಡ) · `od-IN` Odia (ଓଡ଼ିଆ) · `ml-IN` Malayalam (മലയാളം) · `pa-IN` Punjabi (ਪੰਜਾਬੀ) · `as-IN` Assamese (অসমীয়া) · `kok-IN` Konkani (कोंकणी) · `sa-IN` Sanskrit (संस्कृतम्)

### Background Web Push Notifications
Works **even when the browser tab is completely closed** on HTTPS:
- Service Worker served at `/sw.js` with `Service-Worker-Allowed: /` and custom Lock In logo icon
- Encrypted payloads delivered via `pywebpush` + VAPID keys (`app/push.py`)
- Triggered automatically by `app/scheduler.py` alongside WhatsApp reminders, plus synthesized Web Audio chimes when the tab is open

---

## Architecture

```mermaid
flowchart LR
  U[User] <--> W[WhatsApp Cloud API]
  U <--> R[React Dashboard /dashboard]
  R -. On-device webcam .-> M[MediaPipe Face Landmarker]
  W <--> A[FastAPI + Guardrails]
  R <--> A
  A --> S[Saaras STT / Mayura Translate / Document AI]
  S --> G[LangGraph Agent<br/>Sarvam 105B]
  G <--> D[(Supabase Postgres + pgvector)]
  G --> T[Tools: tasks, calendar, RAG, drafts]
  G --> B[Bulbul TTS]
  B --> W
  B --> R
  C[Scheduler 15s loop] --> W
  C --> WP[Web Push / VAPID]
  C --> P[Nudge Calls: Twilio]
  C --> Q[ZenQuotes Daily Quote]
```

---

## Tech Stack

| Layer | Choice |
|---|---|
| Backend API | Python 3.11+, FastAPI, Uvicorn |
| Agent | LangGraph + `sarvam-105b` |
| Speech & Translate | `saaras:v4` (STT), `bulbul:v4-flash` (TTS), `mayura:v1` (Translate) |
| Documents | Sarvam Document AI (`/doc-ai/v1/job/parse`) |
| Embeddings & RAG | `embeddinggemma-2` + Postgres `pgvector` (Supabase) |
| Database | PostgreSQL (`psycopg` with pooled connections + `statement_timeout`) |
| Frontend | React 19, Vite 6, Framer Motion, Lucide Icons |
| Vision Monitor | `@mediapipe/tasks-vision` (Face Landmarker, 100% on-device) |
| Push Notifications | Web Push (`pywebpush` + VAPID) + Service Worker + Web Audio API |
| Quotes | ZenQuotes API (`https://zenquotes.io/api/today`, daily cache + fallback) |
| Voice Calls (stretch) | Twilio Programmable Voice + HMAC-SHA1 webhook verification |
| Deploy | Docker (`Dockerfile` serves both API and compiled React bundle) |

---

## Project Layout

```text
app/
  main.py            # FastAPI app, scheduler lifespan, security middleware, /health, /webhook, /favicon.ico
  web.py             # Dashboard API, signed auth, focus, goals, friends, league, voice, i18n, push, rate limits
  db.py              # Pooled Postgres + pgvector client & auto-migrations
  handler.py         # WhatsApp message router, commands, Document AI, draft approval
  scheduler.py       # 15s loop: morning plan (+ quotes), reminders, sprints, recaps, buddy, push & calls
  extras.py          # Focus sprints, weekly recap, accountability buddy
  calls.py           # Opt-in Twilio outbound nudge calls & keypress webhook
  push.py            # Web Push sender (pywebpush + VAPID)
  quotes.py          # ZenQuotes daily quote fetcher with daily cache & fallback
  languages.py       # 15 Indian languages configuration
  i18n.py            # Sarvam Mayura UI translation with caching
  config.py          # Environment loader
  agent/
    graph.py         # LangGraph StateGraph loop + profile/language/skip-hour injection
    tools.py         # Tool schemas, async handlers, UNTRUSTED_TOOLS gate
  rag/
    store.py         # Chunking, embeddings, cosine similarity search
  services/
    sarvam.py        # Chat, STT, TTS, embeddings, Document AI
    whatsapp.py      # Graph API sender, media download, webhook HMAC check
  static/
    app/             # Compiled React production bundle (served at /dashboard)
    sw.js            # Service Worker for background Web Push
    logo.png         # Lock In logo & favicon
    dashboard.html   # Legacy single-file fallback
frontend/
  public/logo.png    # Public logo asset copied into dist
  src/App.jsx             # Sidebar React UI (Overview, Focus, Tasks, Calendar, Goals, League, Friends, Chat, Memory, Profile)
  src/AuthScreen.jsx      # Neo-Brutalist Login & Sign Up screen (optional WhatsApp phone link)
  src/LanguageDropdown.jsx # Custom Neo-Brutalist 15-language dropdown
  src/FocusMonitor.jsx    # On-device MediaPipe head-pose + eye-gaze distraction monitor
  src/notify.js           # Browser Notification API, Web Audio chime, Web Push subscription
  src/i18n.js             # Frontend locale loader & localStorage cache
  src/api.js              # API client, persistent token storage, 401 redirect, IST helpers
  src/index.css           # Neo-Brutalist Yellow + Blue + Soft Coral design system, custom cursors & animations
  vite.config.js     # Builds directly into ../app/static/app
scripts/
  smoke_sarvam.py    # Live smoke test for chat, TTS, STT, embeddings, and optional Document AI
tests/               # Unit & integration tests (uses TEST_DATABASE_URL, never real data)
```

---

## Security & Guardrails
- **Webhook verification:** Meta HMAC-SHA256 (`x-hub-signature-256`) and Twilio HMAC-SHA1 (`x-twilio-signature`)
- **Signed dashboard auth:** Expiring HMAC-SHA256 Bearer tokens passed in URL `#hash` (fails closed if `DASHBOARD_SECRET` is unset)
- **Privacy-first vision:** MediaPipe Face Landmarker runs 100% locally in the browser; webcam video never leaves your device
- **Untrusted content isolation:** Forwarded messages and uploaded bills/PDFs run with `UNTRUSTED_TOOLS = {"add_task", "list_tasks"}` only
- **Rate limiting:** Per-user sliding-window limits on `chat`, `voice`, `tts`, `upload`, `notes`, `focus`, `friends/add`, `tasks`, `goals`, and `push/test`
- **Upload validation:** MIME whitelist + magic-byte checks (JPEG, PNG, PDF) + size caps
- **Security headers & safe errors:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and generic JSON `500` responses
- **User data isolation:** Every table is scoped by `"user"`, and `delete my data` wipes all records across all tables (including `push_subs`, `goals`, `friends`, and `friend_codes`)

---

## Environment Variables

Copy `.env.example` to `.env` and fill in:

| Variable | Description |
|---|---|
| `SARVAM_API_KEY` | Sarvam API key (starts with `sk_`) |
| `WHATSAPP_TOKEN` | Meta System User access token (`whatsapp_business_messaging`, `whatsapp_business_management`) |
| `WHATSAPP_PHONE_ID` | WhatsApp Cloud API Phone Number ID |
| `WHATSAPP_NUMBER` | *(Optional)* Bot phone number for the **Open WhatsApp** link in the Assistant tab |
| `WHATSAPP_VERIFY_TOKEN` | Secret string entered in Meta Webhook verification |
| `WHATSAPP_APP_SECRET` | Meta App Secret (for webhook HMAC signature checks) |
| `GRAPH_API_VERSION` | Meta Graph API version (e.g. `v25.0`) |
| `DATABASE_URL` | Postgres URI with `pgvector` (e.g. Supabase **Session pooler** URI) |
| `DOC_LANGUAGE` | Document AI language code (default `en-IN`) |
| `PUBLIC_URL` | Public HTTPS base URL (e.g. ngrok or deployed host) |
| `DASHBOARD_SECRET` | Strong random secret (`python -c "import secrets; print(secrets.token_hex(32))"`) |
| `VAPID_PUBLIC_KEY` | *(Optional)* VAPID public key for background Web Push |
| `VAPID_PRIVATE_KEY` | *(Optional)* VAPID private key for background Web Push |
| `VAPID_SUBJECT` | *(Optional)* Contact URI for VAPID claims (e.g. `mailto:admin@lockin.app`) |
| `TWILIO_ACCOUNT_SID` | *(Optional)* Twilio Account SID for nudge calls |
| `TWILIO_AUTH_TOKEN` | *(Optional)* Twilio Auth Token |
| `TWILIO_FROM` | *(Optional)* Twilio phone number (e.g. `+1XXXXXXXXXX`) |
| `CALL_AFTER_MINUTES` | *(Optional)* Delay before calling after a missed nudge (default `30`) |

> Never commit `.env` or point `TEST_DATABASE_URL` at your real database (`tests/conftest.py` truncates tables before each test).

---

## Local Setup

### 1. Install backend dependencies
```powershell
pip install -r requirements.txt
```

### 2. Run the FastAPI server
```powershell
uvicorn app.main:app --host 127.0.0.1 --port 8000 --reload
```

### 3. Expose HTTPS for WhatsApp webhooks & Web Push (local dev)
```powershell
ngrok http 8000
```
In Meta Developer Dashboard → **WhatsApp → Configuration → Webhook**:
- **Callback URL:** `https://<your-ngrok-host>/webhook`
- **Verify token:** matches `WHATSAPP_VERIFY_TOKEN`
- Subscribe to the **`messages`** webhook field (and ensure your app is subscribed to your WABA via `subscribed_apps`).

### 4. Frontend development (optional)
The compiled React bundle is already in `app/static/app/`. To tweak the UI:
```powershell
npm install --prefix frontend
npm run dev --prefix frontend      # Hot reload on http://localhost:5173 (proxies /api to :8000)
npm run build --prefix frontend    # Rebuild into app/static/app for FastAPI & Docker
```

### 5. Smoke tests
```powershell
python -m scripts.smoke_sarvam                  # chat, TTS, STT, embeddings
python -m scripts.smoke_sarvam path\to\bill.pdf # includes Document AI
```

---

## WhatsApp Commands

| Command | Action |
|---|---|
| `dashboard` / `profile` | Sends a signed 24-hour link to your **Lock In** web app |
| `start` / `focus` | Starts a 10-minute focus sprint |
| `recap` | Shows your 7-day completed/postponed summary and streak |
| `buddy` | Generates a pairing code for an accountability buddy |
| `accept <code>` | Pairs you as a friend's accountability buddy |
| `stop buddy` | Removes the buddy link |
| `call me on` / `call me off` | Enables or disables opt-in Twilio nudge calls |
| `delete my data` | Deletes all your tasks, goals, notes, history, drafts, profile, push subs, and links |

---

## Deploy (Free Options)

The included [Dockerfile](Dockerfile) serves both the FastAPI API and the compiled React frontend (`app/static/app/`) on a single container (no Node runtime required in production), paired with **free Supabase Postgres + `pgvector`**.

| Host | Free Tier | Always-on? | Notes |
|---|---|---|---|
| **Render (Free Web Service)** | 512 MB RAM, auto HTTPS | Sleeps after 15m idle | Easiest deploy; pair with a free 5-min [UptimeRobot](https://uptimerobot.com) ping to `/health` |
| **Koyeb (Free Eco)** | 512 MB RAM, auto HTTPS | Sleeps unless pinged | Good EU/US region proximity to Supabase |
| **Hugging Face Spaces (Docker)** | 2 vCPU, 16 GB RAM | Sleeps after 48h idle | Most generous free resources, no card required |
| **Oracle Cloud Always Free** | Up to 4 ARM vCPU / 24 GB | **24/7 always-on** | Best permanent host |

### Render Free deploy checklist (~5 minutes)
1. Push your repo to GitHub (confirm `.env` is ignored and `app/static/app/` is committed).
2. Create a **New Web Service** on [render.com](https://render.com) → connect your GitHub repo → **Docker** runtime → **Free** plan.
3. Add all environment variables from `.env` (including `VAPID_*` keys and `PUBLIC_URL=https://<your-app>.onrender.com`).
4. Keep **1 instance** so the built-in 15s scheduler never sends duplicate nudges.
5. Add a free 5-minute HTTP monitor on [uptimerobot.com](https://uptimerobot.com) pointing to `https://<your-app>.onrender.com/health` so reminders stay awake.
6. Update the Meta WhatsApp webhook to `https://<your-app>.onrender.com/webhook` and subscribe to `messages`.
