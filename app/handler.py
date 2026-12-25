import asyncio
import logging
from collections import defaultdict

from app.agent import graph
from app.services import sarvam, whatsapp

locks = defaultdict(asyncio.Lock)  # one message at a time per user (single process)


async def handle(msg: dict) -> None:
    user = msg["from"]
    async with locks[user]:
        try:
            language = None
            if msg.get("type") == "text":
                text = msg["text"]["body"]
            elif msg.get("type") == "audio":
                audio = await whatsapp.download_media(msg["audio"]["id"])
                text, language = await sarvam.transcribe(audio)
            else:
                await whatsapp.send_text(user, "Send me text or a voice note.")
                return
            reply = await graph.run(user, text)
            await whatsapp.send_text(user, reply)  # text first: faster, and a fallback
        except Exception:
            logging.exception("message failed")
            await whatsapp.send_text(user, "Something broke. Please try again.")
            return
        if msg["type"] == "audio":
            try:
                await whatsapp.send_audio(user, await sarvam.speak(reply, language or "hi-IN"))
            except Exception:
                logging.exception("voice reply failed")
