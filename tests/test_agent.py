import asyncio
import json

from app import db, handler
from app.services import sarvam, whatsapp


def test_voice_note_creates_task(monkeypatch, tmp_path):
    monkeypatch.setenv("DB_PATH", str(tmp_path / "t.db"))
    sent = []
    args = json.dumps({"title": "bill", "steps": ["a", "b", "c"]})
    replies = [
        {"role": "assistant", "content": None, "tool_calls": [
            {"id": "1", "type": "function",
             "function": {"name": "add_task", "arguments": args}}]},
        {"role": "assistant", "content": "ठीक है"},
    ]

    async def chat(messages, tools):
        return replies.pop(0)

    async def download(media_id):
        return b"ogg"

    async def transcribe(audio):
        return "बिल भरना है", "hi-IN"

    async def speak(text, language):
        return b"mp3"

    async def send_text(to, body):
        sent.append(body)

    async def send_audio(to, audio):
        sent.append(audio)

    for mod, name, fn in [(sarvam, "chat", chat), (sarvam, "transcribe", transcribe),
                          (sarvam, "speak", speak), (whatsapp, "download_media", download),
                          (whatsapp, "send_text", send_text),
                          (whatsapp, "send_audio", send_audio)]:
        monkeypatch.setattr(mod, name, fn)
    asyncio.run(handler.handle({"from": "u1", "type": "audio", "audio": {"id": "x"}}))
    assert sent == ["ठीक है", b"mp3"]
    assert db.list_tasks("u1")[0]["steps"] == ["a", "b", "c"]
    assert db.complete_task("someone_else", 1) == {"ok": False}
