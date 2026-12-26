import base64
import hashlib
import hmac

from fastapi.testclient import TestClient

from app import calls, db
from app.main import app


def test_snooze_key(monkeypatch):
    monkeypatch.setenv("TWILIO_AUTH_TOKEN", "t")
    monkeypatch.setenv("PUBLIC_URL", "https://x.test")
    task = db.add_task("u", "x", ["a"], "2026-01-01T10:00:00+05:30")
    calls.pending["c1"] = {"user": "u", "task": task["id"], "audio": b"mp3"}
    client = TestClient(app)

    assert client.get("/call/audio/c1").content == b"mp3"
    assert client.post("/call/key/c1", data={"Digits": "2"}).status_code == 403
    signed = "https://x.test/call/key/c1Digits2"
    signature = base64.b64encode(hmac.new(b"t", signed.encode(), hashlib.sha1).digest()).decode()
    r = client.post("/call/key/c1", data={"Digits": "2"},
                    headers={"x-twilio-signature": signature})
    assert "Snoozed" in r.text
    assert not db.list_tasks("u")[0]["due"].startswith("2026-01-01")