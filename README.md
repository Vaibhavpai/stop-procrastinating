# Lock In

A multilingual **WhatsApp + Web** accountability agent that turns everyday tasks into a 2-minute first step, tracks your goals and streaks, and keeps you moving with smart nudges, friends, and weekly leagues.

Built for the **Sarvam Year-End Hackathon 2026** (*Stop Procrastinating* track).

---

## What's Built

### WhatsApp Voice & Text Agent
- **Multilingual voice & text** in Indian languages (including code-mixed Hinglish/Marathi) using Sarvam `saaras:v4` (STT) and `bulbul:v4-flash` (TTS)
- **LangGraph agent (`sarvam-105b`)** with tool calling: `add_task`, `list_tasks`, `complete_task`, `reschedule_task`, `shrink_task`, `calendar_link`, `save_note`, `search_notes`, `draft_message`
- **Bill / notice photo & PDF parsing** via Sarvam Document AI → turns uploads into dated tasks (treated as untrusted data with restricted tools)
- **Draft & approve:** drafts WhatsApp/email messages and waits for an explicit `yes` / `no` before returning a clickable `wa.me` / `mailto:` link
- **RAG memory** over notes, uploaded documents, and task history using `embeddinggemma-2` + Supabase `pgvector`
- **Anti-procrastination loop:** excuse handling (shrinks to a 2-min step instead of lecturing), skip-hour detection, morning plans with **daily motivational quotes**, and quiet hours per user profile
- **Extras:** 10-minute focus sprints (`start`/`focus`), weekly recap (`recap`), opt-in accountability buddy (`buddy` / `accept <code>` / `stop buddy`), and opt-in Twilio nudge calls (`call me on` / `call me off`, press `1` to start or `2` to snooze)

### Standalone Web App (`Lock In` React Dashboard)
Served directly by FastAPI at `/dashboard#<signed-token>` (built with **React + Vite + Framer Motion + Lucide Icons**, no separate Node server required in production):
- **Overview:** Focus Hero ("do only this now"), live 10-minute sprint timer, KPI cards with **animated fire streak**, **Daily motivation** quote card, 7-day momentum chart, skip-hour insight, quick shortcuts, and interactive **Mini Calendar** (task due dates & goal targets)
- **Tasks:** Quick add (+ *Break it down with AI* shortcut), Scheduled/Unscheduled filters, expandable step cards, inline 2-minute Shrink, Reschedule, Google Calendar link, and Mark Done
- **Goals:** **Daily / Short-term / Long-term** goals with preset/custom durations, target dates, progress bars, check-ins, and completion tracking
- **Weekly League:** Bronze → Silver → Gold → Platinum → Diamond tiers, real weekly XP scoring, **9 competitive bots** + real friends, and Top 3 promotion / drop zones
- **Friends & Streaks:** Shareable `SP-XXXXXX` friend codes, bidirectional add/remove, and privacy-safe streak leaderboard (never exposes tasks, notes, or chat history)
- **Assistant:** Full LangGraph chat directly from the web, bill/PDF upload, quick prompt chips, and inline draft approval
- **Memory:** Save and semantically search notes in Supabase `pgvector`
- **Profile & Settings:** Profile summary card with inline edit/confirmation, wake/sleep quiet hours, accountability buddy management, Twilio calls toggle, and `Delete my data`

---

## Architecture

```mermaid
flowchart LR
  U[User] <--> W[WhatsApp Cloud API]
  U <--> R[React Dashboard /dashboard]
  W <--> A[FastAPI + Guardrails]
  R <--> A
  A --> S[Saaras STT / Document AI]
  S --> G[LangGraph Agent<br/>Sarvam 105B]
  G <--> D[(Supabase Postgres + pgvector)]
  G --> T[Tools: tasks, calendar, RAG, drafts]
  G --> B[Bulbul TTS]
  B --> W
  C[Scheduler] --> G
  C --> P[Nudge Calls: Twilio]
  C --> Q[Daily Quotes]
```

---

## Tech Stack

| Layer | Choice |
|---|---|
| Backend API | Python 3.11+, FastAPI, Uvicorn |
| Agent | LangGraph + `sarvam-105b` |
| Speech | `saaras:v4` (STT), `bulbul:v4-flash` (TTS) |
| Documents | Sarvam Document AI (`/doc-ai/v1/job/parse`) |
| Embeddings & RAG | `embeddinggemma-2` + Postgres `pgvector` (Supabase) |
| Database | PostgreSQL (`psycopg` with pooled connections + `statement_timeout`) |
| Frontend | React 19, Vite 6, Framer Motion, Lucide Icons |
| Scheduler | Built-in async background loop (run **1 replica only**) |
| Voice Calls (stretch) | Twilio Programmable Voice + HMAC-SHA1 webhook verification |
| Deploy | Docker (`Dockerfile` serves both API and compiled React bundle) |

---

## Project Layout

```text
app/
  main.py            # FastAPI app, scheduler lifespan, security middleware, /health, /webhook
  web.py             # Dashboard API, signed auth, goals, friends, league, rate limits
  db.py              # Pooled Postgres + pgvector client & auto-migrations
  handler.py         # WhatsApp message router, commands, Document AI, draft approval
  scheduler.py       # Morning plan (+ quotes), due nudges, sprints, recaps, buddy & calls
  extras.py          # Focus sprints, weekly recap, accountability buddy
  calls.py           # Opt-in Twilio outbound nudge calls & keypress webhook
  quotes.py          # Daily motivational quotes
  config.py          # Environment loader
  agent/
    graph.py         # LangGraph StateGraph loop + profile/skip-hour prompt injection
    tools.py         # Tool schemas, async handlers, UNTRUSTED_TOOLS gate
  rag/
    store.py         # Chunking, embeddings, cosine similarity search
  services/
    sarvam.py        # Chat, STT, TTS, embeddings, Document AI
    whatsapp.py      # Graph API sender, media download, webhook HMAC check
  static/
    app/             # Compiled React production bundle (served at /dashboard)
    dashboard.html   # Legacy single-file fallback
frontend/
  src/App.jsx        # Sidebar React UI (Overview, Tasks, Goals, League, Friends, Chat, Memory, Profile)
  src/api.js         # API client & IST date helpers
  src/index.css      # Light/dark design system, animations, responsive layout
  vite.config.js     # Builds directly into ../app/static/app
scripts/
  smoke_sarvam.py    # Live smoke test for chat, TTS, STT, embeddings, and optional Document AI
tests/               # Unit & integration tests (uses TEST_DATABASE_URL, never real data)
```

---

## Security & Guardrails
- **Webhook verification:** Meta HMAC-SHA256 (`x-hub-signature-256`) and Twilio HMAC-SHA1 (`x-twilio-signature`)
- **Signed dashboard auth:** Expiring HMAC-SHA256 Bearer tokens passed in URL `#hash` (never in query strings/logs); fails closed if `DASHBOARD_SECRET` is unset
- **Untrusted content isolation:** Forwarded messages and uploaded bills/PDFs run with `UNTRUSTED_TOOLS = {"add_task", "list_tasks"}` only
- **Rate limiting:** Per-user sliding-window limits on `chat`, `upload`, `notes`, `friends/add`, `tasks`, and `goals`
- **Upload validation:** MIME whitelist + magic-byte checks (JPEG, PNG, PDF) + 15 MB size limit
- **Input & quota limits:** Control-char stripping, ISO 8601 `due` validation, open task/goal caps per user
- **Security headers & safe errors:** `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`, and generic JSON `500` responses
- **User data isolation:** Every table is scoped by `"user"`, and `delete my data` wipes all records across all tables

---

## Environment Variables

Copy `.env.example` to `.env` and fill in:

| Variable | Description |
|---|---|
| `SARVAM_API_KEY` | Sarvam API key (starts with `sk_`) |
| `WHATSAPP_TOKEN` | Meta System User access token (`whatsapp_business_messaging`, `whatsapp_business_management`) |
| `WHATSAPP_PHONE_ID` | WhatsApp Cloud API Phone Number ID |
| `WHATSAPP_VERIFY_TOKEN` | Secret string entered in Meta Webhook verification |
| `WHATSAPP_APP_SECRET` | Meta App Secret (for webhook HMAC signature checks) |
| `GRAPH_API_VERSION` | Meta Graph API version (e.g. `v25.0`) |
| `DATABASE_URL` | Postgres URI with `pgvector` (e.g. Supabase **Session pooler** URI) |
| `DOC_LANGUAGE` | Document AI language code (default `en-IN`) |
| `PUBLIC_URL` | Public HTTPS base URL (e.g. ngrok or deployed host) |
| `DASHBOARD_SECRET` | Strong random secret (`python -c "import secrets; print(secrets.token_hex(32))"`) |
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

### 3. Expose HTTPS for WhatsApp webhooks (local dev)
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
| `delete my data` | Deletes all your tasks, goals, notes, history, drafts, profile, and links |

---

## Deploy

The included [Dockerfile](Dockerfile) serves both the FastAPI API and the compiled React frontend on a single container (no Node runtime required in production).

1. Use an **always-on** host (e.g., Railway, Fly.io, or a VPS) so scheduled nudges and morning plans don't sleep.
2. Keep **Replicas = 1** so the built-in scheduler doesn't send duplicate nudges.
3. Set all environment variables (including `PUBLIC_URL=https://<your-host>`).
4. Point the Meta WhatsApp webhook to `https://<your-host>/webhook` and subscribe to `messages`.
5. For lowest latency, place your server in the same cloud region as your Supabase/Postgres instance.
