"""Dashboard and profile. Login is a signed, expiring link sent over WhatsApp."""
import base64
import hashlib
import hmac
import json
import re
import secrets
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta
from pathlib import Path
from typing import Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, BackgroundTasks, Depends, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse, Response
from pydantic import BaseModel, Field, model_validator

from app import calls, db, extras, handler, i18n, languages, push, quotes
from app.agent import graph, tools
from app.config import env
from app.rag import store
from app.services import sarvam, whatsapp

router = APIRouter()
STATIC_DIR = Path(__file__).parent / "static"
REACT_INDEX = STATIC_DIR / "app" / "index.html"
REACT_ASSETS = STATIC_DIR / "app" / "assets"
PAGE = STATIC_DIR / "dashboard.html"
IST = ZoneInfo("Asia/Kolkata")
ALLOWED_MIMES = {
    "image/jpeg": "jpg",
    "image/png": "png",
    "application/pdf": "pdf",
}
MAGIC_BYTES = {
    "image/jpeg": (b"\xff\xd8\xff",),
    "image/png": (b"\x89PNG\r\n\x1a\n",),
    "application/pdf": (b"%PDF-",),
}
MAX_OPEN_TASKS = 200
MAX_OPEN_GOALS = 50
_rate_buckets: dict[tuple[str, str], deque[float]] = defaultdict(deque)
_CTRL_RE = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


def _clean_text(value: str) -> str:
    return _CTRL_RE.sub("", value).strip()


def _valid_due(value: str | None) -> str | None:
    if not value or not value.strip():
        return None
    raw = value.strip()
    try:
        datetime.fromisoformat(raw)
    except ValueError:
        raise HTTPException(422, detail="Invalid due date/time format (expected ISO 8601).")
    return raw


def _rate_limit(user: str, bucket: str, limit: int, window_s: int = 60) -> None:
    now = time.monotonic()
    q = _rate_buckets[(user, bucket)]
    cutoff = now - window_s
    while q and q[0] < cutoff:
        q.popleft()
    if len(q) >= limit:
        raise HTTPException(429, detail="Too many requests. Please slow down and try again.")
    q.append(now)


def _sign(data: str) -> str:
    return hmac.new(env("DASHBOARD_SECRET").encode(), data.encode(), hashlib.sha256).hexdigest()


def make_token(user: str, ttl: int = 86400) -> str:
    data = base64.urlsafe_b64encode(f"{user}|{int(time.time()) + ttl}".encode()).decode()
    return f"{data}.{_sign(data)}"


def link(user: str) -> str:
    if not env("DASHBOARD_SECRET") or not env("PUBLIC_URL"):
        return "The dashboard isn't set up yet."
    return (f"Your dashboard (valid 24 hours, don't share it):\n"
            f"{env('PUBLIC_URL').rstrip('/')}/dashboard#{make_token(user)}")


def current_user(authorization: str = Header("")) -> str:
    if not env("DASHBOARD_SECRET"):
        raise HTTPException(401)
    data, _, signature = authorization.removeprefix("Bearer ").partition(".")
    if data and signature and hmac.compare_digest(signature.encode(), _sign(data).encode()):
        try:
            user, expires = base64.urlsafe_b64decode(data).decode().rsplit("|", 1)
            if int(expires) > time.time():
                return user
        except Exception:
            pass
    raise HTTPException(401)


class Profile(BaseModel):
    name: str = Field("", max_length=60)
    about: str = Field("", max_length=500)
    wake: int = Field(ge=0, le=23)
    sleep: int = Field(ge=1, le=24)
    lang: str = Field("en-IN", max_length=16)

    @model_validator(mode="after")
    def order(self):
        if self.sleep <= self.wake:
            raise ValueError("sleep must be after wake")
        self.lang = languages.normalize_lang(self.lang)
        return self


class TaskCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    steps: list[str] = Field(default_factory=list, max_length=10)
    due: str | None = None


class TaskShrink(BaseModel):
    first_step: str = Field(min_length=1, max_length=200)


class TaskReschedule(BaseModel):
    due: str = Field(min_length=1, max_length=64)


class ChatIn(BaseModel):
    message: str = Field(min_length=1, max_length=4000)


class NoteIn(BaseModel):
    text: str = Field(min_length=1, max_length=4000)


class NoteQuery(BaseModel):
    question: str = Field(min_length=1, max_length=500)


class BuddyAccept(BaseModel):
    code: str = Field(min_length=1, max_length=32)


class CallToggle(BaseModel):
    enabled: bool


class GoalCreate(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    horizon: Literal["daily", "short", "long"] = "short"
    duration_days: int = Field(ge=1, le=3650)


class GoalCheckIn(BaseModel):
    delta: int = Field(default=1, ge=-30, le=30)


class SpeakIn(BaseModel):
    text: str = Field(min_length=1, max_length=1500)
    language: str = Field("en-IN", max_length=16)


class FriendAdd(BaseModel):
    code: str = Field(min_length=1, max_length=24)


def streak(days, today):
    done = set(days)
    day = today if today in done else today - timedelta(days=1)
    n = 0
    while day in done:
        n, day = n + 1, day - timedelta(days=1)
    return n


def _sprint_state(user: str):
    rows = db.query('SELECT ends FROM sprints WHERE "user"=%s', (user,))
    if not rows or not rows[0]["ends"]:
        return None
    ends = rows[0]["ends"]
    if ends <= datetime.now(IST):
        return None
    return {"ends": ends.isoformat()}


def _buddy_state(user: str):
    own = db.query('SELECT code, buddy FROM buddies WHERE "user"=%s', (user,))
    linked_as_buddy = db.query('SELECT "user" FROM buddies WHERE buddy=%s', (user,))
    return {
        "code": own[0]["code"] if own else None,
        "has_buddy": bool(own and own[0]["buddy"]),
        "helping": len(linked_as_buddy),
    }


def _calls_state(user: str):
    on = bool(db.query('SELECT "user" FROM callers WHERE "user"=%s', (user,)))
    return {"enabled": on, "configured": calls.configured()}


@router.get("/dashboard")
@router.get("/dashboard/")
def page():
    return FileResponse(REACT_INDEX if REACT_INDEX.exists() else PAGE)


@router.get("/dashboard/assets/{filename}")
def asset(filename: str):
    target = (REACT_ASSETS / filename).resolve()
    if not target.is_file() or REACT_ASSETS.resolve() not in target.parents:
        raise HTTPException(404)
    return FileResponse(target)


@router.get("/dashboard/logo.png")
def logo():
    target = STATIC_DIR / "logo.png"
    if not target.is_file():
        raise HTTPException(404)
    return FileResponse(target, media_type="image/png")


@router.get("/sw.js")
def service_worker():
    sw_path = STATIC_DIR / "sw.js"
    return FileResponse(
        sw_path,
        media_type="application/javascript",
        headers={"Service-Worker-Allowed": "/"},
    )


@router.get("/api/me")
def me(user: str = Depends(current_user)):
    now = datetime.now(IST)
    today = now.date()
    days = db.done_days(user)
    tasks = db.list_tasks(user)
    goals = db.list_goals(user)
    cur_streak = streak(days, today)
    week_counts = [sum(d == today - timedelta(days=i) for d in days) for i in range(6, -1, -1)]
    done_7d = sum(week_counts)
    dodged = db.query(
        'SELECT count(*) AS n FROM events WHERE "user"=%s AND created > now() - interval \'7 days\'',
        (user,),
    )[0]["n"]
    recap_text = (f"Your week: {done_7d} done, {dodged} postponed, {len(tasks)} open. "
                  f"Streak: {cur_streak} days.")
    return {
        "profile": db.get_profile(user),
        "tasks": tasks,
        "goals": goals,
        "week": week_counts,
        "streak": cur_streak,
        "recap": recap_text,
        "sprint": _sprint_state(user),
        "buddy": _buddy_state(user),
        "calls": _calls_state(user),
        "draft": db.get_draft(user),
        "skip_hour": db.skip_hour(user),
        "friend_count": len(db.list_friends(user)),
        "quote": quotes.daily_quote(today),
        "languages": languages.LANGUAGES,
        "account": _account_state(user),
        "whatsapp_url": f"https://wa.me/{''.join(ch for ch in (env('WHATSAPP_NUMBER') or '15556694091') if ch.isdigit())}?text=Hi%20Lock%20In!",
    }


def _account_state(user: str):
    acct = db.get_account_by_user(user)
    is_phone = user.isdigit() and len(user) >= 10
    return {
        "email": acct["email"] if acct else None,
        "user_id": user,
        "whatsapp_linked": is_phone,
        "created": acct["created"].isoformat() if acct and acct.get("created") else None,
    }


@router.put("/api/profile")
def update(profile: Profile, user: str = Depends(current_user)):
    db.save_profile(user, **profile.model_dump())
    return {"ok": True}


@router.post("/api/tasks")
def create_task(task: TaskCreate, user: str = Depends(current_user)):
    _rate_limit(user, "tasks", 60)
    if len(db.list_tasks(user)) >= MAX_OPEN_TASKS:
        raise HTTPException(400, detail=f"Limit reached: max {MAX_OPEN_TASKS} open tasks.")
    title = _clean_text(task.title)
    if not title:
        raise HTTPException(422, detail="Task title cannot be empty.")
    clean_steps = [_clean_text(s) for s in task.steps if _clean_text(s)] or [title]
    due = _valid_due(task.due)
    return db.add_task(user, title, clean_steps, due)


@router.post("/api/tasks/{task_id}/done")
async def done(task_id: int, user: str = Depends(current_user)):
    if not (await tools.complete_task(user, task_id))["ok"]:
        raise HTTPException(404)
    return {"ok": True}


@router.post("/api/tasks/{task_id}/shrink")
def shrink(task_id: int, body: TaskShrink, user: str = Depends(current_user)):
    if not db.set_first_step(user, task_id, body.first_step.strip())["ok"]:
        raise HTTPException(404)
    return {"ok": True}


@router.post("/api/tasks/{task_id}/reschedule")
async def reschedule(task_id: int, body: TaskReschedule, user: str = Depends(current_user)):
    due = _valid_due(body.due)
    if not due:
        raise HTTPException(422, detail="Due time is required.")
    if not (await tools.reschedule_task(user, task_id, due))["ok"]:
        raise HTTPException(404)
    return {"ok": True}


@router.get("/api/tasks/{task_id}/calendar")
def calendar(task_id: int, user: str = Depends(current_user)):
    out = tools.calendar_link(user, task_id)
    if "error" in out:
        raise HTTPException(400, detail=out["error"])
    return out


@router.get("/api/history")
def history(user: str = Depends(current_user)):
    return {"messages": db.recent_history(user, limit=30)}


@router.post("/api/chat")
async def chat(body: ChatIn, user: str = Depends(current_user)):
    _rate_limit(user, "chat", 20)
    text = _clean_text(body.message)
    if not text:
        raise HTTPException(422, detail="Message cannot be empty.")
    async with handler.locks[user]:
        db.touch(user)
        if reply := handler.command(user, text):
            db.add_history(user, "user", text)
            db.add_history(user, "assistant", reply)
            return {"reply": reply, "draft": db.get_draft(user)}
        before = db.get_draft(user)
        reply = (await graph.run(user, text)).strip()
        draft = db.get_draft(user)
        return {"reply": reply, "draft": draft if draft and draft != before else db.get_draft(user)}


@router.post("/api/upload")
async def upload(file: UploadFile = File(...), user: str = Depends(current_user)):
    _rate_limit(user, "upload", 10)
    mime = file.content_type or ""
    if mime not in ALLOWED_MIMES:
        raise HTTPException(400, detail="Only JPG, PNG and PDF files are supported.")
    data = await file.read()
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(400, detail="File must be under 15 MB.")
    if not any(data.startswith(sig) for sig in MAGIC_BYTES[mime]):
        raise HTTPException(400, detail="File contents do not match the declared file type.")
    async with handler.locks[user]:
        db.touch(user)
        ext = ALLOWED_MIMES[mime]
        content = await sarvam.parse_document(data, file.filename or f"upload.{ext}", mime)
        await store.remember(user, content)
        reply = (await graph.run(user, handler.SHARED.format(content[:6000]), untrusted=True)).strip()
        return {"reply": reply, "chars": len(content)}


@router.post("/api/draft/decision")
def draft_decision(body: ChatIn, user: str = Depends(current_user)):
    word = body.message.strip().lower()
    if word not in handler.YES | handler.NO:
        raise HTTPException(400, detail="Reply must be yes or no.")
    reply = handler.command(user, word)
    if reply is None:
        raise HTTPException(404, detail="No pending draft.")
    return {"reply": reply, "draft": None}


@router.post("/api/sprint/start")
def sprint_start(user: str = Depends(current_user)):
    reply = extras.command(user, "start")
    return {"reply": reply, "sprint": _sprint_state(user)}


@router.post("/api/sprint/stop")
def sprint_stop(user: str = Depends(current_user)):
    db.query('DELETE FROM sprints WHERE "user"=%s', (user,))
    return {"ok": True, "sprint": None}


@router.post("/api/notes")
async def save_note(body: NoteIn, user: str = Depends(current_user)):
    _rate_limit(user, "notes", 30)
    ok = await store.remember(user, _clean_text(body.text))
    return {"ok": ok}


@router.post("/api/notes/search")
async def search_notes(body: NoteQuery, user: str = Depends(current_user)):
    _rate_limit(user, "notes", 30)
    notes = await store.search(user, _clean_text(body.question), k=5)
    return {"notes": notes}


@router.post("/api/buddy/create")
def buddy_create(user: str = Depends(current_user)):
    return {"reply": extras.command(user, "buddy"), "buddy": _buddy_state(user)}


@router.post("/api/buddy/accept")
def buddy_accept(body: BuddyAccept, user: str = Depends(current_user)):
    reply = extras.command(user, f"accept {body.code.strip().lower()}")
    return {"reply": reply, "buddy": _buddy_state(user)}


@router.post("/api/buddy/stop")
def buddy_stop(user: str = Depends(current_user)):
    return {"reply": extras.command(user, "stop buddy"), "buddy": _buddy_state(user)}


@router.post("/api/calls")
def toggle_calls(body: CallToggle, user: str = Depends(current_user)):
    reply = calls.command(user, "call me on" if body.enabled else "call me off")
    return {"reply": reply, "calls": _calls_state(user)}


@router.delete("/api/me")
def wipe(user: str = Depends(current_user)):
    db.delete_user(user)
    return {"ok": True}


@router.get("/api/i18n/{lang}")
async def get_i18n(lang: str, user: str = Depends(current_user)):
    code = languages.normalize_lang(lang)
    strings = await i18n.get_translations(code)
    return {"lang": code, "strings": strings}


@router.get("/api/goals")
def get_goals(user: str = Depends(current_user)):
    return {"goals": db.list_goals(user)}


@router.post("/api/goals")
def create_goal(goal: GoalCreate, user: str = Depends(current_user)):
    _rate_limit(user, "goals", 60)
    if sum(1 for g in db.list_goals(user) if not g["done"]) >= MAX_OPEN_GOALS:
        raise HTTPException(400, detail=f"Limit reached: max {MAX_OPEN_GOALS} active goals.")
    title = _clean_text(goal.title)
    if not title:
        raise HTTPException(422, detail="Goal title cannot be empty.")
    today = datetime.now(IST).date()
    target = today + timedelta(days=max(0, goal.duration_days - 1))
    return db.add_goal(user, title, goal.horizon, goal.duration_days, target)


@router.post("/api/goals/{goal_id}/checkin")
def goal_checkin(goal_id: int, body: GoalCheckIn, user: str = Depends(current_user)):
    row = db.check_in_goal(user, goal_id, body.delta)
    if not row:
        raise HTTPException(404)
    return row


@router.post("/api/goals/{goal_id}/done")
def goal_done(goal_id: int, user: str = Depends(current_user)):
    if not db.complete_goal(user, goal_id):
        raise HTTPException(404)
    return {"ok": True}


@router.delete("/api/goals/{goal_id}")
def goal_delete(goal_id: int, user: str = Depends(current_user)):
    if not db.delete_goal(user, goal_id):
        raise HTTPException(404)
    return {"ok": True}


def _friend_card(uid: str, today, is_me: bool = False):
    prof = db.get_profile(uid)
    days = db.done_days(uid)
    week_done = sum(today - timedelta(days=6) <= d <= today for d in days)
    active_goals = sum(1 for g in db.list_goals(uid) if not g["done"])
    fallback_name = "You" if is_me else f"Friend {hashlib.sha256(uid.encode()).hexdigest()[:4].upper()}"
    return {
        "ref": "me" if is_me else hashlib.sha256(uid.encode()).hexdigest()[:12],
        "name": prof["name"] or fallback_name,
        "about": prof["about"] or "",
        "streak": streak(days, today),
        "week_done": week_done,
        "active_goals": active_goals,
        "is_me": is_me,
    }


@router.get("/api/friends")
def get_friends(user: str = Depends(current_user)):
    today = datetime.now(IST).date()
    code = db.get_or_create_friend_code(user, f"SP-{secrets.token_hex(3).upper()}")
    board = [_friend_card(user, today, is_me=True)]
    for fid in db.list_friends(user):
        board.append(_friend_card(fid, today, is_me=False))
    board.sort(key=lambda r: (r["streak"], r["week_done"], r["active_goals"]), reverse=True)
    return {"code": code, "leaderboard": board}


@router.post("/api/friends/add")
def add_friend(body: FriendAdd, user: str = Depends(current_user)):
    _rate_limit(user, "friends_add", 10)
    friend, err = db.add_friend_by_code(user, _clean_text(body.code))
    if err:
        raise HTTPException(400, detail=err)
    return get_friends(user)


@router.delete("/api/friends/{ref}")
def delete_friend(ref: str, user: str = Depends(current_user)):
    for fid in db.list_friends(user):
        if hashlib.sha256(fid.encode()).hexdigest()[:12] == ref:
            db.remove_friend(user, fid)
            return get_friends(user)
    raise HTTPException(404)


LEAGUE_TIERS = [
    ("Bronze", 0, 100),
    ("Silver", 100, 250),
    ("Gold", 250, 450),
    ("Platinum", 450, 700),
    ("Diamond", 700, 1200),
]

LEAGUE_BOTS = [
    ("Aarav Bot", "Exam sprint daily", 160, 6, 9),
    ("Meera Bot", "Zero-procrastination mornings", 135, 5, 7),
    ("Kabir Bot", "Shipping side projects", 110, 4, 6),
    ("Diya Bot", "Deep work 9-11 AM", 92, 4, 5),
    ("Rohan Bot", "Placement prep grind", 74, 3, 4),
    ("Ananya Bot", "2-minute rule fan", 58, 2, 3),
    ("Vikram Bot", "Evening study club", 42, 2, 2),
    ("Zoya Bot", "Small steps every day", 28, 1, 2),
    ("Dev Bot", "Just getting started", 14, 1, 1),
]


def _tier_for(xp: int):
    for name, low, high in LEAGUE_TIERS:
        if xp < high or name == "Diamond":
            return {"name": name, "min": low, "max": high}
    return {"name": "Bronze", "min": 0, "max": 100}


def _xp_for_user(uid: str, today):
    days = db.done_days(uid)
    week_done = sum(today - timedelta(days=6) <= d <= today for d in days)
    cur_streak = streak(days, today)
    goals = db.list_goals(uid)
    done_goals = sum(1 for g in goals if g["done"])
    checkins = sum(g["progress"] for g in goals)
    xp = week_done * 15 + cur_streak * 10 + done_goals * 20 + checkins * 5
    return xp, cur_streak, week_done


@router.get("/api/league")
def get_league(user: str = Depends(current_user)):
    now = datetime.now(IST)
    today = now.date()
    day_of_week = today.weekday() + 1  # 1 (Mon) .. 7 (Sun)
    scale = 0.65 + (day_of_week / 7.0) * 0.55

    my_xp, my_streak, my_week_done = _xp_for_user(user, today)
    my_prof = db.get_profile(user)
    tier = _tier_for(my_xp)

    # Days left until Sunday night IST reset
    days_left = 7 - now.weekday()

    entries = [{
        "ref": "me",
        "name": my_prof["name"] or "You",
        "tagline": my_prof["about"] or "Climbing the board",
        "xp": my_xp,
        "streak": my_streak,
        "week_done": my_week_done,
        "is_me": True,
        "is_bot": False,
    }]

    for fid in db.list_friends(user):
        fxp, fstreak, fwd = _xp_for_user(fid, today)
        fprof = db.get_profile(fid)
        entries.append({
            "ref": hashlib.sha256(fid.encode()).hexdigest()[:12],
            "name": fprof["name"] or f"Friend {hashlib.sha256(fid.encode()).hexdigest()[:4].upper()}",
            "tagline": fprof["about"] or "Friend",
            "xp": fxp,
            "streak": fstreak,
            "week_done": fwd,
            "is_me": False,
            "is_bot": False,
        })

    # Seeded deterministic bot variance per ISO week so ranks feel lively
    week_num = today.isocalendar()[1]
    for i, (bname, btag, base_xp, bstreak, bdone) in enumerate(LEAGUE_BOTS):
        jitter = ((week_num * 37 + i * 19) % 25) - 10
        bxp = max(10, int(round((base_xp + jitter) * scale)))
        entries.append({
            "ref": f"bot-{i}",
            "name": bname,
            "tagline": btag,
            "xp": bxp,
            "streak": bstreak,
            "week_done": max(1, int(round(bdone * scale))),
            "is_me": False,
            "is_bot": True,
        })

    entries.sort(key=lambda r: (r["xp"], r["streak"], r["week_done"]), reverse=True)
    for rank, e in enumerate(entries, 1):
        e["rank"] = rank
        e["zone"] = "promote" if rank <= 3 else ("demote" if rank > len(entries) - 2 else "safe")

    return {
        "tier": tier,
        "tiers": [{"name": n, "min": lo, "max": hi} for n, lo, hi in LEAGUE_TIERS],
        "my_xp": my_xp,
        "days_left": days_left,
        "entries": entries,
    }


ALLOWED_AUDIO_MIMES = {
    "audio/webm": "webm",
    "audio/ogg": "ogg",
    "audio/mp4": "mp4",
    "audio/mpeg": "mp3",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
}


@router.post("/api/voice/chat")
async def voice_chat(file: UploadFile = File(...), user: str = Depends(current_user)):
    _rate_limit(user, "voice", 15)
    raw_mime = (file.content_type or "").split(";")[0].strip().lower()
    if raw_mime not in ALLOWED_AUDIO_MIMES:
        raise HTTPException(400, detail="Unsupported audio format.")
    data = await file.read()
    if not data:
        raise HTTPException(400, detail="Empty audio recording.")
    if len(data) > 10 * 1024 * 1024:
        raise HTTPException(400, detail="Audio must be under 10 MB.")
    ext = ALLOWED_AUDIO_MIMES[raw_mime]
    text, detected = await sarvam.transcribe(data, f"voice.{ext}", raw_mime)
    language = detected or "hi-IN"
    text = _clean_text(text)
    if not text:
        raise HTTPException(422, detail="Could not hear any speech. Try again.")
    async with handler.locks[user]:
        db.touch(user)
        db.query('UPDATE contacts SET lang=%s WHERE "user"=%s', (language, user))
        if reply := handler.command(user, text):
            db.add_history(user, "user", text)
            db.add_history(user, "assistant", reply)
            return {"transcript": text, "language": language, "reply": reply, "draft": db.get_draft(user)}
        before = db.get_draft(user)
        reply = (await graph.run(user, text)).strip()
        draft = db.get_draft(user)
        return {
            "transcript": text,
            "language": language,
            "reply": reply,
            "draft": draft if draft and draft != before else db.get_draft(user),
        }


@router.post("/api/voice/speak")
async def voice_speak(body: SpeakIn, user: str = Depends(current_user)):
    _rate_limit(user, "tts", 25)
    text = _clean_text(body.text)
    if not text:
        raise HTTPException(422, detail="Nothing to speak.")
    lang = body.language if re.fullmatch(r"[a-z]{2,3}-[A-Z]{2}", body.language) else db.get_profile(user).get("lang", "en-IN")
    audio = await sarvam.speak(text, lang)
    return Response(audio, media_type="audio/mpeg")


class PushSubKeys(BaseModel):
    p256dh: str = Field(min_length=1, max_length=256)
    auth: str = Field(min_length=1, max_length=128)


class PushSubIn(BaseModel):
    endpoint: str = Field(min_length=10, max_length=2000)
    keys: PushSubKeys


@router.get("/api/push/key")
def push_key(user: str = Depends(current_user)):
    return {
        "configured": push.configured(),
        "public_key": push.public_key(),
        "subscribed": bool(db.list_push_subs(user)),
    }


@router.post("/api/push/subscribe")
def push_subscribe(body: PushSubIn, user: str = Depends(current_user)):
    if not push.configured():
        raise HTTPException(400, detail="Web Push VAPID keys are not configured on the server.")
    if not body.endpoint.startswith("https://"):
        raise HTTPException(422, detail="Push endpoint must use HTTPS.")
    db.save_push_sub(user, body.endpoint, body.keys.p256dh, body.keys.auth)
    return {"ok": True}


@router.post("/api/push/test")
def push_test(user: str = Depends(current_user)):
    _rate_limit(user, "push_test", 10)
    sent = push.notify(user, "Lock In Test Push", "This works even when the browser tab is closed!")
    return {"ok": sent > 0, "sent": sent}


class FocusAnalyzeIn(BaseModel):
    description: str = Field(min_length=2, max_length=1000)


class FocusStartIn(BaseModel):
    duration_minutes: int = Field(default=25, ge=1, le=180)
    topic: str = Field("", max_length=200)


def _fallback_focus_plan(desc: str) -> dict:
    low = desc.lower()
    if any(w in low for w in ("youtube", "yt ", "youtu.be", "video lecture", "playlist")):
        return {
            "need": "youtube",
            "prompt": "Paste the YouTube video link you want to study from so I can embed it right here.",
            "suggested_minutes": 25,
            "first_step": "Open the video and watch just the first 5 minutes without switching tabs.",
        }
    if any(w in low for w in ("book", "pdf", "chapter", "textbook", "paper", "notes", "slides")):
        return {
            "need": "pdf",
            "prompt": "Upload the PDF of the book or notes so you can read it right inside your focus session.",
            "suggested_minutes": 30,
            "first_step": "Open to your current page and read the first section.",
        }
    return {
        "need": "none",
        "prompt": "Got it — ready to lock in. Start your timer and focus on just this first step.",
        "suggested_minutes": 25,
        "first_step": f"Begin working on: {desc[:90]}",
    }


@router.post("/api/focus/analyze")
async def focus_analyze(body: FocusAnalyzeIn, user: str = Depends(current_user)):
    _rate_limit(user, "focus", 20)
    desc = _clean_text(body.description)
    if not desc:
        raise HTTPException(422, detail="Please describe what you are focusing on.")
    fallback = _fallback_focus_plan(desc)
    try:
        reply = await sarvam.chat([
            {
                "role": "system",
                "content": (
                    "You help a user set up a distraction-free focus session. "
                    "Decide what single resource to ask for based on their description:\n"
                    '- "youtube": ONLY if they explicitly want to study/watch from YouTube or a video link.\n'
                    '- "pdf": ONLY if they want to read a book, PDF, textbook, paper, slides, or notes file.\n'
                    '- "none": for everything else (coding, writing, gym, cleaning, revising without mentioning a file/video).\n'
                    "Return STRICT JSON ONLY with keys: need, prompt, suggested_minutes (integer 10-60), first_step."
                ),
            },
            {"role": "user", "content": desc},
        ], [])
        raw = (reply.get("content") or "").strip()
        match = re.search(r"\{.*\}", raw, re.S)
        if match:
            parsed = json.loads(match.group(0))
            need = parsed.get("need")
            if need in ("youtube", "pdf", "none"):
                mins = int(parsed.get("suggested_minutes") or fallback["suggested_minutes"])
                return {
                    "need": need,
                    "prompt": str(parsed.get("prompt") or fallback["prompt"])[:280],
                    "suggested_minutes": max(5, min(120, mins)),
                    "first_step": str(parsed.get("first_step") or fallback["first_step"])[:200],
                }
    except Exception:
        pass
    return fallback


@router.post("/api/focus/start")
def focus_start(body: FocusStartIn, user: str = Depends(current_user)):
    ends = datetime.now(IST) + timedelta(minutes=body.duration_minutes)
    db.query(
        'INSERT INTO sprints("user",ends) VALUES (%s,%s) '
        'ON CONFLICT ("user") DO UPDATE SET ends=EXCLUDED.ends',
        (user, ends),
    )
    return {"ok": True, "sprint": _sprint_state(user), "duration_minutes": body.duration_minutes}


def _hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("ascii"), n=2**14, r=8, p=1)
    return f"scrypt${salt}${base64.b64encode(dk).decode('ascii')}"


def _verify_password(password: str, stored: str) -> bool:
    try:
        scheme, salt, digest_b64 = stored.split("$", 2)
        if scheme != "scrypt":
            return False
        dk = hashlib.scrypt(password.encode("utf-8"), salt=salt.encode("ascii"), n=2**14, r=8, p=1)
        expected = base64.b64decode(digest_b64.encode("ascii"))
        return hmac.compare_digest(dk, expected)
    except Exception:
        return False


class SignupIn(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    email: str = Field(min_length=4, max_length=120)
    password: str = Field(min_length=6, max_length=128)
    phone: str = Field("", max_length=20)


class LoginIn(BaseModel):
    email: str = Field(min_length=4, max_length=120)
    password: str = Field(min_length=1, max_length=128)


@router.post("/api/auth/signup")
def auth_signup(body: SignupIn, tasks: BackgroundTasks):
    email = _clean_text(body.email).lower()
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email):
        raise HTTPException(422, detail="Enter a valid email address.")
    _rate_limit(email, "auth", 10)
    if db.get_account_by_email(email):
        raise HTTPException(409, detail="An account with this email already exists. Try logging in.")
    digits = "".join(ch for ch in body.phone if ch.isdigit())
    user_id = digits if len(digits) >= 10 else f"web_{secrets.token_hex(8)}"
    if db.get_account_by_user(user_id):
        raise HTTPException(409, detail="This WhatsApp number is already linked to an account.")
    name = _clean_text(body.name)
    pw_hash = _hash_password(body.password)
    db.create_account(email, user_id, pw_hash)
    existing = db.get_profile(user_id)
    db.save_profile(user_id, name, existing["about"], existing["wake"], existing["sleep"], existing.get("lang", "en-IN"))
    if len(digits) >= 10:
        tasks.add_task(whatsapp.send_welcome, digits, name)
    token = make_token(user_id, ttl=7 * 86400)
    return {"ok": True, "token": token, "email": email, "name": name, "welcome_queued": len(digits) >= 10}


@router.post("/api/auth/login")
def auth_login(body: LoginIn):
    email = _clean_text(body.email).lower()
    _rate_limit(email, "auth", 15)
    acct = db.get_account_by_email(email)
    if not acct or not _verify_password(body.password, acct["password_hash"]):
        raise HTTPException(401, detail="Invalid email or password.")
    prof = db.get_profile(acct["user"])
    token = make_token(acct["user"], ttl=7 * 86400)
    return {"ok": True, "token": token, "email": acct["email"], "name": prof.get("name", "")}


class AccountUpdateIn(BaseModel):
    email: str = Field("", max_length=120)
    current_password: str = Field("", max_length=128)
    new_password: str = Field("", max_length=128)


@router.put("/api/account")
def update_account(body: AccountUpdateIn, user: str = Depends(current_user)):
    _rate_limit(user, "account_update", 10)
    acct = db.get_account_by_user(user)
    new_email = _clean_text(body.email).lower()
    if new_email and not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", new_email):
        raise HTTPException(422, detail="Enter a valid email address.")
    if body.new_password and len(body.new_password) < 6:
        raise HTTPException(422, detail="New password must be at least 6 characters.")

    if not acct:
        if not new_email or not body.new_password:
            raise HTTPException(422, detail="Enter both an email and a password (6+ chars) to enable web login.")
        if db.get_account_by_email(new_email):
            raise HTTPException(409, detail="That email is already used by another account.")
        db.create_account(new_email, user, _hash_password(body.new_password))
        return {"ok": True, "account": _account_state(user)}

    if not new_email and not body.new_password:
        raise HTTPException(422, detail="Enter a new email or password to update.")
    if not body.current_password or not _verify_password(body.current_password, acct["password_hash"]):
        raise HTTPException(401, detail="Current password is incorrect.")

    if new_email and new_email != acct["email"]:
        existing = db.get_account_by_email(new_email)
        if existing and existing["user"] != user:
            raise HTTPException(409, detail="That email is already used by another account.")
        db.update_account_email(user, new_email)
    if body.new_password:
        db.update_account_password(user, _hash_password(body.new_password))
    return {"ok": True, "account": _account_state(user)}
