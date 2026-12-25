import hashlib
import hmac

import httpx

from app.config import env


def valid_signature(body: bytes, header: str | None) -> bool:
    secret = env("WHATSAPP_APP_SECRET")
    if not secret or not header:
        return False
    expected = "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected.encode(), header.encode())


def messages(payload: dict):
    """Yield incoming messages; status updates have none."""
    for entry in payload.get("entry", []):
        for change in entry.get("changes", []):
            yield from change.get("value", {}).get("messages", [])


def _graph(path: str) -> str:
    return f"https://graph.facebook.com/{env('GRAPH_API_VERSION')}/{path}"


def _client() -> httpx.AsyncClient:
    return httpx.AsyncClient(timeout=30,
                             headers={"Authorization": f"Bearer {env('WHATSAPP_TOKEN')}"})


async def _send(to: str, kind: str, content: dict) -> None:
    async with _client() as client:
        r = await client.post(_graph(f"{env('WHATSAPP_PHONE_ID')}/messages"), json={
            "messaging_product": "whatsapp", "to": to, "type": kind, kind: content})
    if r.is_error:
        print("WhatsApp send failed:", r.status_code, r.text)


async def send_text(to: str, body: str) -> None:
    await _send(to, "text", {"body": body[:4000]})


async def download_media(media_id: str) -> bytes:
    async with _client() as client:
        meta = await client.get(_graph(media_id))
        meta.raise_for_status()
        r = await client.get(meta.json()["url"])
        r.raise_for_status()
        return r.content


async def send_audio(to: str, audio: bytes) -> None:
    async with _client() as client:
        r = await client.post(_graph(f"{env('WHATSAPP_PHONE_ID')}/media"),
                              data={"messaging_product": "whatsapp", "type": "audio/mpeg"},
                              files={"file": ("reply.mp3", audio, "audio/mpeg")})
        r.raise_for_status()
    await _send(to, "audio", {"id": r.json()["id"]})
