import asyncio
import base64
import io
import zipfile

import httpx

from app.config import env


async def _post(path, **kw):
    async with httpx.AsyncClient(base_url="https://api.sarvam.ai", timeout=60) as client:
        r = await client.post(path, headers={"api-subscription-key": env("SARVAM_API_KEY")}, **kw)
        r.raise_for_status()
        return r.json()


async def _get(path):
    async with httpx.AsyncClient(base_url="https://api.sarvam.ai", timeout=30) as client:
        r = await client.get(path, headers={"api-subscription-key": env("SARVAM_API_KEY")})
        r.raise_for_status()
        return r.json()


async def chat(messages, tools):
    d = await _post("/v2/chat/completions", json={
        "model": "sarvam-105b", "messages": messages, "tools": tools,
        "max_tokens": 4000, "reasoning_effort": "low"})
    return d["choices"][0]["message"]


async def transcribe(audio: bytes, filename: str = "voice.ogg", mime: str = "audio/ogg"):
    """Returns (text, language_code). The REST endpoint is for short clips."""
    d = await _post("/speech-to-text", data={"model": "saaras:v4"},
                    files={"file": (filename, audio, mime)})
    return d["transcript"], d.get("language_code")


async def speak(text: str, language: str) -> bytes:
    d = await _post("/text-to-speech", json={
        "text": text[:1500], "target_language_code": language,
        "model": "bulbul:v4-flash", "output_audio_codec": "mp3"})
    return base64.b64decode(d["audios"][0])


async def embed(text: str) -> list[float]:
    d = await _post("/v2/embeddings", json={"model": "embeddinggemma-2", "input": text})
    return d["data"][0]["embedding"]


async def parse_document(data: bytes, filename: str, mime: str, attempts: int = 45) -> str:
    """Document AI Parse: submit, poll, download the ZIP, return its markdown."""
    job = await _post("/doc-ai/v1/job/parse", files={"file": (filename, data, mime)},
                      data={"language": env("DOC_LANGUAGE", "en-IN"), "output_format": "md"})
    path = f"/doc-ai/v1/job/{job['job_id']}"
    for _ in range(attempts):
        status = (await _get(f"{path}/status"))["status"]
        if status in ("completed", "partially_completed"):
            break
        if status in ("failed", "rejected"):
            raise RuntimeError(f"document job {status}")
        await asyncio.sleep(2)
    else:
        raise TimeoutError("document job timed out")
    info = await _get(f"{path}/download-url")
    url = info.get("url") or info["download_url"]
    async with httpx.AsyncClient(timeout=60) as client:  # presigned: no API key
        r = await client.get(url)
        r.raise_for_status()
    with zipfile.ZipFile(io.BytesIO(r.content)) as z:
        return "\n".join(z.read(n).decode("utf-8", "replace")
                         for n in z.namelist() if n.endswith(".md"))