import asyncio
from datetime import datetime

from app import db, scheduler
from app.services import sarvam, whatsapp


def test_nudge_once_then_again_after_reschedule(monkeypatch):
    sent = []

    async def chat(messages, tools):
        raise RuntimeError("offline")  # exercises the English fallback

    async def send_text(to, body):
        sent.append(body)

    monkeypatch.setattr(sarvam, "chat", chat)
    monkeypatch.setattr(whatsapp, "send_text", send_text)
    db.add_history("u", "user", "hi")
    task = db.add_task("u", "Pay bill", ["open app"], "2026-12-28T10:00:00+05:30")
    now = datetime(2026, 12, 28, 11, 0, tzinfo=scheduler.IST)

    asyncio.run(scheduler.tick(now))
    asyncio.run(scheduler.tick(now))
    assert len(sent) == 1 and "open app" in sent[0]

    db.reschedule_task("u", task["id"], "2026-12-28T10:30:00+05:30")
    asyncio.run(scheduler.tick(now.replace(hour=23)))  # quiet hours
    assert len(sent) == 1
    asyncio.run(scheduler.tick(now))
    assert len(sent) == 2

    asyncio.run(scheduler.tick(now.replace(day=29, hour=8)))
    asyncio.run(scheduler.tick(now.replace(day=29, hour=8)))
    assert sum("Morning" in m for m in sent) == 1


def test_shrink_and_skip_pattern():
    task = db.add_task("u", "x", ["a"])
    db.set_first_step("u", task["id"], "tiny")
    assert db.list_tasks("u")[0]["steps"] == ["tiny", "a"]
    for _ in range(3):
        db.log_postpone("u", 20)
    assert db.skip_hour("u") == 20