"""Stretch: opt-in nudge call through Twilio. Press 1 to start, 2 to snooze."""
import base64
import hashlib
import hmac
import secrets
from datetime import datetime, timedelta
from urllib.parse import parse_qsl
from xml.sax.saxutils import escape

import httpx
from fastapi import APIRouter, HTTPException, Request, Response

from app import db, extras
from app.config import env
from app.services import sarvam

router = APIRouter()
pending: dict[str, dict] = {}  # call id -> audio and task (single process)


def configured():
    return all(env(k) for k in ("TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN",
                                "TWILIO_FROM", "PUBLIC_URL"))


def command(user, word):
    if word == "call me on":
        db.query("INSERT INTO callers VALUES (%s) ON CONFLICT DO NOTHING", (user,))
        return "Calls on: at most one a day, never in quiet hours. Send 'call me off' to stop."
    if word == "call me off":
        db.query('DELETE FROM callers WHERE "user"=%s', (user,))
        return "Calls off."
    return None


async def dial(user, task):
    row = db.query('SELECT lang FROM contacts WHERE "user"=%s', (user,))
    language = (row and row[0]["lang"]) or "en-IN"
    message = (f"Reminder: {task['title']} is waiting. "
               "Press 1 if you are starting now, or 2 to snooze for 30 minutes.")
    if language != "en-IN":
        reply = await sarvam.chat([{"role": "user", "content":
            f"Translate into {language}. Output only the translation: {message}"}], [])
        message = reply["content"]
    call_id = secrets.token_urlsafe(16)
    pending[call_id] = {"user": user, "task": task["id"],
                        "audio": await sarvam.speak(message, language)}
    base = env("PUBLIC_URL").rstrip("/")
    twiml = (f'<Response><Gather numDigits="1" action="{escape(base)}/call/key/{call_id}">'
             f"<Play>{escape(base)}/call/audio/{call_id}</Play></Gather></Response>")
    sid = env("TWILIO_ACCOUNT_SID")
    async with httpx.AsyncClient(timeout=20, auth=(sid, env("TWILIO_AUTH_TOKEN"))) as client:
        r = await client.post(f"https://api.twilio.com/2010-04-01/Accounts/{sid}/Calls.json",
                              data={"To": f"+{user}", "From": env("TWILIO_FROM"), "Twiml": twiml})
        r.raise_for_status()


async def place_due_calls(now, send):
    if not configured():
        return
    wait = timedelta(minutes=int(env("CALL_AFTER_MINUTES", "30")))
    for row in db.query('SELECT "user" FROM callers'):
        user = row["user"]
        profile = db.get_profile(user)
        if not profile["wake"] <= now.hour < profile["sleep"]:
            continue
        for task in db.query('SELECT id,title,due FROM tasks WHERE "user"=%s AND NOT done '
                             "AND nudged = due", (user,)):
            due = datetime.fromisoformat(task["due"])
            due = due if due.tzinfo else due.replace(tzinfo=extras.IST)
            # only recently overdue tasks, one call per day
            if wait <= now - due < wait + timedelta(hours=2) and db.claim_plan(
                    user, f"call-{now.date()}"):
                await dial(user, task)


def valid_signature(url, params, signature):
    data = url + "".join(k + v for k, v in sorted(params.items()))
    digest = hmac.new(env("TWILIO_AUTH_TOKEN").encode(), data.encode(), hashlib.sha1).digest()
    return hmac.compare_digest(base64.b64encode(digest), signature.encode())


@router.get("/call/audio/{call_id}")
def audio(call_id: str):
    if call_id not in pending:
        raise HTTPException(404)
    return Response(pending[call_id]["audio"], media_type="audio/mpeg")


@router.post("/call/key/{call_id}")
async def key(call_id: str, request: Request):
    params = dict(parse_qsl((await request.body()).decode(), keep_blank_values=True))
    url = f"{env('PUBLIC_URL').rstrip('/')}/call/key/{call_id}"
    if not env("TWILIO_AUTH_TOKEN") or not valid_signature(
            url, params, request.headers.get("x-twilio-signature", "")):
        raise HTTPException(403)
    call = pending.pop(call_id, None)
    say = "Goodbye."
    if call and params.get("Digits") == "1":
        extras.command(call["user"], "start")
        say = "Great. Your ten minutes start now."
    elif call and params.get("Digits") == "2":
        later = datetime.now(extras.IST) + timedelta(minutes=30)
        db.reschedule_task(call["user"], call["task"], later.isoformat(timespec="minutes"))
        db.log_postpone(call["user"], datetime.now(extras.IST).hour)
        say = "Snoozed for thirty minutes."
    return Response(f"<Response><Say>{say}</Say></Response>", media_type="application/xml")