from fastapi.testclient import TestClient

from app import db, web
from app.main import app
from app.services import sarvam


def test_dashboard(monkeypatch):
    async def embed(text):
        return [1.0]

    monkeypatch.setattr(sarvam, "embed", embed)
    monkeypatch.setenv("DASHBOARD_SECRET", "s")
    client = TestClient(app)
    mine = db.add_task("u", "mine", ["a"])
    other = db.add_task("v", "other", ["b"])
    auth = {"Authorization": "Bearer " + web.make_token("u")}

    assert client.get("/dashboard").status_code == 200
    assert client.get("/api/me").status_code == 401
    expired = {"Authorization": "Bearer " + web.make_token("u", -1)}
    assert client.get("/api/me", headers=expired).status_code == 401

    body = {"name": "A", "about": "", "wake": 9, "sleep": 23}
    assert client.put("/api/profile", json=body, headers=auth).status_code == 200
    assert client.put("/api/profile", json={**body, "sleep": 5}, headers=auth).status_code == 422
    assert client.post(f"/api/tasks/{other['id']}/done", headers=auth).status_code == 404
    assert client.post(f"/api/tasks/{mine['id']}/done", headers=auth).status_code == 200
    data = client.get("/api/me", headers=auth).json()
    assert data["streak"] == 1 and data["tasks"] == [] and data["profile"]["name"] == "A"