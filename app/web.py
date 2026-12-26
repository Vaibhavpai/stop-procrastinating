"""Dashboard and profile. Login is a signed, expiring link sent over WhatsApp."""
import base64
import hashlib
import hmac
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field, model_validator

from app import db
from app.agent import tools
from app.config import env

router = APIRouter()
PAGE = Path(__file__).parent / "static" / "dashboard.html"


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


def streak(days, today):
    done = set(days)
    day = today if today in done else today - timedelta(days=1)
    n = 0
    while day in done:
        n, day = n + 1, day - timedelta(days=1)
    return n


@router.get("/dashboard")
def page():
    return FileResponse(PAGE)


@router.get("/api/me")
def me(user: str = Depends(current_user)):
    today = datetime.now(ZoneInfo("Asia/Kolkata")).date()
    days = db.done_days(user)
    return {"profile": db.get_profile(user), "tasks": db.list_tasks(user),
            "week": [sum(d == today - timedelta(days=i) for d in days) for i in range(6, -1, -1)],
            "streak": streak(days, today)}


@router.put("/api/profile")
def update(profile: Profile, user: str = Depends(current_user)):
    db.save_profile(user, **profile.model_dump())
    return {"ok": True}


@router.post("/api/tasks/{task_id}/done")
async def done(task_id: int, user: str = Depends(current_user)):
    if not (await tools.complete_task(user, task_id))["ok"]:
        raise HTTPException(404)
    return {"ok": True}