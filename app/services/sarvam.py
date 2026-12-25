import base64

import httpx

from app.config import env


async def _post(path, **kw):
    async with httpx.AsyncClient(base_url="https://api.sarvam.ai", timeout=60) as client:
        r = await client.post(path, headers={"api-subscription-key": env("SARVAM_API_KEY")}, **kw)
        r.raise_for_status()
        return r.json()


async def chat(messages, tools):
    d = await _post("/v2/chat/completions", json={
        "model": "sarvam-105b", "messages": messages, "tools": tools,
        "max_tokens": 2000, "reasoning_effort": "low"})
    return d["choices"][0]["message"]


async def transcribe(audio: bytes):
    """Returns (text, language_code). The REST endpoint is for short clips."""
    d = await _post("/speech-to-text", data={"model": "saaras:v4"},
                    files={"file": ("voice.ogg", audio, "audio/ogg")})
    return d["transcript"], d.get("language_code")


async def speak(text: str, language: str) -> bytes:
    d = await _post("/text-to-speech", json={
        "text": text[:1500], "target_language_code": language,
        "model": "bulbul:v4-flash", "output_audio_codec": "mp3"})
    return base64.b64decode(d["audios"][0])
