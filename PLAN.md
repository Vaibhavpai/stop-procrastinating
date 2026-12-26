# Stop Procrastinating: Build Plan

Deadline: treat **Dec 29 night** as final (confirm on Discord). Assumes a solo build.

## Rules
- A phase starts only when the previous exit check passes.
- Public repo, at least one real commit and one social post a day.
- Never commit `.env`.

## Phase 0: Setup (Dec 25)
- [x] Repo, `.env.example`, FastAPI `/health`
- [x] Sarvam API key, WhatsApp Cloud API test number
- [x] Deploy the empty app, point the webhook at it (verified locally via ngrok)
- [x] One test call each: chat, STT, TTS, embeddings (Document AI pending Phase 2)

**Exit:** a WhatsApp text is echoed back from the deployed server.

## Phase 1: Voice agent core (Dec 26)
- [x] Webhook signature check, message de-duplication
- [x] Voice note → Saaras → text; reply → Bulbul → voice
- [x] LangGraph agent: add, list, complete, reschedule
- [x] Break it down, language mirroring

**Exit:** a Hindi voice note creates a task and returns 3 steps.

## Phase 2: Actions and RAG (Dec 27)
- [ ] pgvector index of notes and task history
- [ ] Document AI: bill/notice photo → task and deadline
- [ ] Forward to task, Google Calendar tool
- [ ] Draft message/email, wait for approval

**Exit:** a bill photo becomes a dated task; a draft waits for "yes".

## Phase 3: Anti-procrastination loop (Dec 28, morning)
- [ ] Scheduler, morning plan, nudges with motivation line
- [ ] Excuse handler (shrink or reschedule)
- [ ] Procrastination memory (skip patterns from history)

**Exit:** a due task nudges on its own; "later" changes the plan.
**Core is now complete. Tag `v1`.**

## Phase 4: If on schedule (Dec 28, afternoon)
In this order:
- [ ] 10-minute focus sprint
- [ ] Weekly recap and streak
- [ ] Accountability buddy (opt-in only)

## Phase 5: Stretch, nudge call (Dec 28 evening, max 4 hours)
- [ ] Outbound call (Twilio or Exotel) playing Bulbul audio
- [ ] Keypress: 1 = starting now, 2 = snooze
- [ ] Opt-in only, quiet hours respected

**Cut if** the test call fails after 4 hours.

## Phase 6: Ship (Dec 29)
- [ ] Feature freeze at noon
- [ ] Restart test: tasks and reminders survive
- [ ] README updated to match what actually works
- [ ] 2-minute demo video, submit

## Demo script
Hindi voice note → 3 steps → bill photo → nudge → "later" → shrunk step → done → recap.

## Risks
| Risk | Fallback |
|---|---|
| WhatsApp setup stalls | Telegram bot |
| Outside 24-hour window | Approved template message |
| Calendar OAuth takes too long | Internal reminders only |
| Sarvam embeddings fail | Local `bge-m3` |
| Slow voice replies | Send text first, audio after |
