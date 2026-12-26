import asyncio
import logging
from collections import defaultdict
from urllib.parse import quote

from app import calls, db, extras, web
from app.agent import graph
from app.rag import store
from app.services import sarvam, whatsapp

locks = defaultdict(asyncio.Lock)  # one message at a time per user (single process)
YES = {"yes", "y", "ok", "haan", "ha", "हाँ", "हां", "हो"}
NO = {"no", "n", "cancel", "nahi", "नहीं", "नाही"}
SHARED = ("The user shared this content. If it asks them to do something, add a task "
          "with any deadline; otherwise summarise it briefly.\n<content>\n{}\n</content>")


def send_link(recipient, body):
    text = quote(body)
    if "@" in recipient:
        return f"mailto:{quote(recipient, safe='@')}?body={text}"
    digits = "".join(ch for ch in recipient if ch.isdigit())
    return f"https://wa.me/{digits}?text={text}"


def command(user, text):
    """Deterministic commands the model must not control."""
    word = text.strip().lower().rstrip(".!।")
    if word == "delete my data":
        db.delete_user(user)
        return "Your data is deleted."
    if word in ("dashboard", "profile"):
        return web.link(user)
    if reply := extras.command(user, word) or calls.command(user, word):
        return reply
    draft = db.get_draft(user)
    if draft and word in YES | NO:
        db.clear_draft(user)
        if word in NO:
            return "Draft discarded."
        return "Tap to open it, then press send:\n" + send_link(draft["recipient"], draft["body"])
    return None


async def respond(user, msg):
    """Returns (reply, voice_language or None)."""
    kind = msg.get("type")
    forwarded = bool(msg.get("context", {}).get("forwarded")
                     or msg.get("context", {}).get("frequently_forwarded"))
    language = None
    if kind == "text":
        text = msg["text"]["body"]
    elif kind == "audio":
        audio = await whatsapp.download_media(msg["audio"]["id"])
        text, detected = await sarvam.transcribe(audio)
        language = detected or "hi-IN"
        db.query('UPDATE contacts SET lang=%s WHERE "user"=%s', (language, user))
    elif kind in ("image", "document"):
        media = msg[kind]
        mime = media.get("mime_type", "")
        if mime not in ("image/jpeg", "image/png", "application/pdf"):
            return "I can read JPG, PNG and PDF files.", None
        await whatsapp.send_text(user, "Reading it…")
        data = await whatsapp.download_media(media["id"])
        ext = {"image/jpeg": "jpg", "image/png": "png", "application/pdf": "pdf"}[mime]
        content = await sarvam.parse_document(data, f"upload.{ext}", mime)
        content = f"{media.get('caption', '')}\n{content}".strip()
        await store.remember(user, content)
        return await graph.run(user, SHARED.format(content[:6000]), untrusted=True), None
    else:
        return "Send me text, a voice note, a photo or a PDF.", None

    if forwarded:
        await store.remember(user, text)
        return await graph.run(user, SHARED.format(text), untrusted=True), language
    if reply := command(user, text):
        return reply, language
    before = db.get_draft(user)
    reply = await graph.run(user, text)
    draft = db.get_draft(user)
    if draft and draft != before:  # show the exact text being approved
        reply += f"\n\nDraft for {draft['recipient'] or 'your contact'}:\n{draft['body']}\n\nReply yes or no."
    return reply, language


async def handle(msg: dict) -> None:
    user = msg["from"]
    async with locks[user]:
        try:
            db.touch(user)
            reply, language = await respond(user, msg)
            await whatsapp.send_text(user, reply)  # text first: faster, and a fallback
        except Exception:
            logging.exception("message failed")
            await whatsapp.send_text(user, "Something broke. Please try again.")
            return
        if language:
            try:
                await whatsapp.send_audio(user, await sarvam.speak(reply, language))
            except Exception:
                logging.exception("voice reply failed")