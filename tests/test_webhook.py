import hashlib
import hmac
import json

from fastapi.testclient import TestClient

from app import handler
from app.main import app

client = TestClient(app)


def test_health():
    assert client.get("/health").json() == {"ok": True}


def test_verify(monkeypatch):
    monkeypatch.setenv("WHATSAPP_VERIFY_TOKEN", "abc")
    params = {"hub.mode": "subscribe", "hub.verify_token": "abc", "hub.challenge": "42"}
    assert client.get("/webhook", params=params).text == "42"
    params["hub.verify_token"] = "bad"
    assert client.get("/webhook", params=params).status_code == 403


def test_signature_and_dedup(monkeypatch, tmp_path):
    handled = []

    async def fake(msg):
        handled.append(msg["id"])

    monkeypatch.setattr(handler, "handle", fake)
    monkeypatch.setenv("DB_PATH", str(tmp_path / "t.db"))
    monkeypatch.setenv("WHATSAPP_APP_SECRET", "s")
    body = json.dumps({"entry": [{"changes": [{"value": {"messages": [
        {"id": "m1", "type": "text", "from": "91x", "text": {"body": "hi"}}]}}]}]}).encode()
    sig = {"x-hub-signature-256": "sha256=" + hmac.new(b"s", body, hashlib.sha256).hexdigest()}
    assert client.post("/webhook", content=body).status_code == 401
    for _ in range(2):
        assert client.post("/webhook", content=body, headers=sig).status_code == 200
    assert handled == ["m1"]
