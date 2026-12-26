# Stop Procrastinating

A multilingual WhatsApp agent that does your everyday tasks, or shrinks them to a 5-minute first step.

Built for the Sarvam Year-End Hackathon 2026, *Stop Procrastinating* track.

> **Status:** in development. Features below are planned until ticked in [PLAN.md](PLAN.md).

## Features
- Voice and text in Indian languages, including code-mixed speech
- Task breakdown, excuse handling, morning plan, nudges
- Bill/notice photo or forwarded message → task with deadline
- Drafts messages and acts only after approval
- RAG over your notes and task history
- Optional: focus sprints, recap, buddy, nudge call

## Architecture
```mermaid
flowchart LR
  U[User] <--> W[WhatsApp Cloud API]
  W <--> A[FastAPI webhook]
  A --> S[Saaras STT / Document AI]
  S --> G[LangGraph agent<br/>Sarvam 105B]
  G <--> D[(Postgres + pgvector)]
  G --> T[Tools: tasks, calendar, drafts]
  G --> B[Bulbul TTS]
  B --> A
  C[Scheduler] --> G
  C --> P[Nudge call: Twilio/Exotel]
```

## Tech stack
| Layer | Choice |
|---|---|
| API | Python 3.11, FastAPI |
| Agent | LangGraph |
| LLM | `sarvam-105b` |
| Speech | `saaras:v4`, `bulbul:v4-flash` |
| Documents | Sarvam Document AI |
| Embeddings | EmbeddingGemma 2 (Sarvam Token Factory) |
| Data | Postgres + pgvector |
| Scheduler | APScheduler |
| Deploy | Docker, always-on host |

## Design decisions
- Live tasks and calendar are queried directly; RAG holds only history and documents.
- Anything sent on your behalf needs a "yes".
- All data is scoped by user ID. "Delete my data" removes it.
- Forwarded and uploaded content is treated as data, never as instructions.

## Planned layout
```
app/
  main.py        # webhook, health
  agent/         # graph, prompts, tools
  services/      # sarvam, whatsapp, calendar, calls
  rag/           # ingest, retrieve
  scheduler.py
  db.py
tests/
Dockerfile
docker-compose.yml
.env.example
```

`DATABASE_URL` needs Postgres with pgvector. `docker compose up` provides one locally.
Calendar is an "add to calendar" link (no OAuth). Approved drafts open as a prefilled link; you press send.
Tests wipe the database in `TEST_DATABASE_URL`.

## Environment
```
SARVAM_API_KEY=
WHATSAPP_TOKEN=
WHATSAPP_PHONE_ID=
WHATSAPP_VERIFY_TOKEN=
WHATSAPP_APP_SECRET=
DATABASE_URL=
DOC_LANGUAGE=en-IN
TELEPHONY_API_KEY=
```

## Run (once scaffolded)
```bash
cp .env.example .env
docker compose up --build
```

## Deploy
1. Create a Postgres database with the `vector` extension.
2. Deploy the Docker image on an always-on instance (sleeping free tiers miss nudges).
3. Set the environment variables.
4. Set the WhatsApp webhook to `https://<host>/webhook` and subscribe to `messages`.
5. Run one scheduler instance only, to avoid duplicate nudges.