import asyncio
import json
import logging
from contextlib import asynccontextmanager, suppress

from pathlib import Path
from fastapi import BackgroundTasks, FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, PlainTextResponse, RedirectResponse, Response

from app import calls, db, handler, scheduler, web
from app.config import env
from app.services import whatsapp

@asynccontextmanager
async def lifespan(app):
    job = asyncio.create_task(scheduler.loop())
    yield
    job.cancel()
    with suppress(asyncio.CancelledError):
        await job


app = FastAPI(title="Lock In", lifespan=lifespan)


@app.middleware("http")
async def guardrails(request: Request, call_next):
    try:
        response = await call_next(request)
    except Exception:
        logging.exception("unhandled request error")
        response = JSONResponse({"detail": "Internal server error."}, status_code=500)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
    return response


app.include_router(web.router)
app.include_router(calls.router)


@app.get("/")
def root():
    return RedirectResponse("/dashboard")


@app.get("/favicon.ico")
def favicon():
    logo = Path(__file__).parent / "static" / "logo.png"
    if logo.is_file():
        return FileResponse(logo, media_type="image/png")
    return Response(status_code=204)


@app.get("/health")
def health():
    return {"ok": True}


@app.get("/webhook")
def verify(request: Request):
    q = request.query_params
    token = env("WHATSAPP_VERIFY_TOKEN")
    if token and q.get("hub.mode") == "subscribe" and q.get("hub.verify_token") == token:
        return PlainTextResponse(q.get("hub.challenge", ""))
    raise HTTPException(403)


@app.post("/webhook")
async def receive(request: Request, tasks: BackgroundTasks):
    body = await request.body()
    if not whatsapp.valid_signature(body, request.headers.get("x-hub-signature-256")):
        raise HTTPException(401)
    for msg in whatsapp.messages(json.loads(body)):
        if db.first_time(msg["id"]):
            tasks.add_task(handler.handle, msg)
    return {"ok": True}