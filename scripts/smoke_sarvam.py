"""One live call each: chat, TTS, STT, embeddings. Run: python -m scripts.smoke_sarvam"""
import asyncio
import base64
import mimetypes
import sys

import httpx

from app.config import env
from app.services.sarvam import parse_document

BASE = "https://api.sarvam.ai"
client = httpx.Client(base_url=BASE, timeout=60,
                      headers={"api-subscription-key": env("SARVAM_API_KEY")})
audio = b""


def check(name, fn):
    try:
        print(f"OK   {name}: {fn()}")
    except httpx.HTTPStatusError as e:
        print(f"FAIL {name}: {e.response.status_code} {e.response.text[:300]}")
    except Exception as e:
        print(f"FAIL {name}: {e!r}")


def post(path, **kw):
    r = client.post(path, **kw)
    r.raise_for_status()
    return r.json()


def chat():
    d = post("/v2/chat/completions", json={
        "model": "sarvam-105b", "max_tokens": 1000,
        "messages": [{"role": "user", "content": "Say hello in Hindi."}]})
    return d["choices"][0]["message"]["content"]


def tts():
    global audio
    d = post("/text-to-speech", json={
        "text": "कल बिजली का बिल भरना है", "target_language_code": "hi-IN",
        "model": "bulbul:v4-flash"})
    audio = base64.b64decode(d["audios"][0])
    return f"{len(audio)} bytes"


def stt():
    d = post("/speech-to-text", data={"model": "saaras:v4"},
             files={"file": ("test.wav", audio, "audio/wav")})
    return d["transcript"]


def embed():
    d = post("/v2/embeddings", json={"model": "embeddinggemma-2", "input": "pay the bill"})
    return f"{len(d['data'][0]['embedding'])} dimensions"


for name, fn in [("chat", chat), ("tts", tts), ("stt", stt), ("embeddings", embed)]:
    check(name, fn)

if len(sys.argv) > 1:  # optional: python -m scripts.smoke_sarvam bill.pdf
    path = sys.argv[1]
    mime = mimetypes.guess_type(path)[0]
    with open(path, "rb") as f:
        data = f.read()
    check("document", lambda: asyncio.run(parse_document(data, path, mime))[:300])