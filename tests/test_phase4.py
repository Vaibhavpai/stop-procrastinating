import asyncio
from datetime import datetime, timedelta

from app import db, extras


def test_sprint_and_buddy():
    sent = []

    async def send(user, text):
        sent.append((user, text))

    now = datetime.now(extras.IST).replace(hour=15)
    extras.command("u", "start")
    asyncio.run(extras.end_sprints(datetime.now(extras.IST), send))
    assert not sent
    asyncio.run(extras.end_sprints(datetime.now(extras.IST) + timedelta(minutes=11), send))
    assert sent.pop()[0] == "u"

    code = extras.command("u", "buddy").split("accept ")[1].split()[0]
    assert "valid" in extras.command("u", f"accept {code}")  # can't be your own buddy
    db.touch("f")
    extras.command("f", f"accept {code}")
    due = (now - timedelta(hours=3)).isoformat()
    task = db.add_task("u", "Pay bill", ["a"], due)
    db.mark_nudged(task["id"], due)
    asyncio.run(extras.alert_buddies(now, send))
    asyncio.run(extras.alert_buddies(now, send))
    assert len(sent) == 1 and sent[0][0] == "f"
    assert "1 postponed" not in extras.recap("u")
    extras.command("f", "stop buddy")
    assert db.query("SELECT * FROM buddies") == []