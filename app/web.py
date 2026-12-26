"""Dashboard and profile. Login is a signed, expiring link sent over WhatsApp."""
import base64
import hashlib
import hmac
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, File, Header, HTTPException, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, model_validator

from app import calls, db, extras, handler
from app.agent import graph, tools
from app.config import env
from app.rag import store
from app.services import sarvam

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
    data, _, signature = authorization.removeprefix("Bearer ").partition(".")
    if env("DASHBOARD_SECRET") and hmac.compare_digest(signature.encode(), _sign(data).encode()):
        user, expires = base64.urlsafe_b64decode(data).decode().rsplit("|", 1)
        if int(expires) > time.time():
            return user
    raise HTTPException(401)


class Profile(BaseModel):
    name: str = Field("", max_length=60)
    about: str = Field("", max_length=500)
    wake: int = Field(ge=0, le=23)
    sleep: int = Field(ge=1, le=24)

    @model_validator(mode="after")
    def order(self):
        if self.sleep <= self.wake:
            raise ValueError("sleep must be after wake")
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


@router.get("/api/me")
def me(user: str = Depends(current_user)):
    now = datetime.now(IST)
    today = now.date()
    days = db.done_days(user)
    return {
        "profile": db.get_profile(user),
        "tasks": db.list_tasks(user),
        "week": [sum(d == today - timedelta(days=i) for d in days) for i in range(6, -1, -1)],
        "streak": streak(days, today),
        "recap": extras.recap(user, now),
        "sprint": _sprint_state(user),
        "buddy": _buddy_state(user),
        "calls": _calls_state(user),
        "draft": db.get_draft(user),
        "skip_hour": db.skip_hour(user),
    }


@router.put("/api/profile")
def update(profile: Profile, user: str = Depends(current_user)):
    db.save_profile(user, **profile.model_dump())
    return {"ok": True}


@router.post("/api/tasks")
def create_task(task: TaskCreate, user: str = Depends(current_user)):
    clean_steps = [s.strip() for s in task.steps if s.strip()] or [task.title.strip()]
    due = task.due.strip() if task.due and task.due.strip() else None
    return db.add_task(user, task.title.strip(), clean_steps, due)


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
    if not (await tools.reschedule_task(user, task_id, body.due.strip()))["ok"]:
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
    async with handler.locks[user]:
        db.touch(user)
        text = body.message.strip()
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
    mime = file.content_type or ""
    if mime not in ALLOWED_MIMES:
        raise HTTPException(400, detail="Only JPG, PNG and PDF files are supported.")
    data = await file.read()
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(400, detail="File must be under 15 MB.")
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
    ok = await store.remember(user, body.text.strip())
    return {"ok": ok}


@router.post("/api/notes/search")
async def search_notes(body: NoteQuery, user: str = Depends(current_user)):
    notes = await store.search(user, body.question.strip(), k=5)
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
