from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode
from zoneinfo import ZoneInfo

from app import db
from app.rag import store

IST = ZoneInfo("Asia/Kolkata")


def _tool(name, description, props, required):
    return {"type": "function", "function": {"name": name, "description": description,
            "parameters": {"type": "object", "properties": props, "required": required}}}


ID = {"type": "integer"}
DUE = {"type": "string", "description": "ISO 8601 datetime with +05:30"}

SCHEMAS = [
    _tool("add_task", "Save a new task or reminder. Always set `due` when the user gives a time or asks to be reminded.",
          {"title": {"type": "string"},
           "steps": {"type": "array", "items": {"type": "string"},
                     "description": "1 short step (the title) for simple reminders, or 3 concrete steps for bigger tasks (first under 5 min)"},
           "due": DUE}, ["title", "steps"]),
    _tool("list_tasks", "List open tasks.", {}, []),
    _tool("complete_task", "Mark a task done.", {"task_id": ID}, ["task_id"]),
    _tool("delete_task", "Permanently delete/undo a task by id.", {"task_id": ID}, ["task_id"]),
    _tool("reschedule_task", "Change a task's due time.",
          {"task_id": ID, "due": DUE}, ["task_id", "due"]),
    _tool("shrink_task", "Put a tiny 2-minute step first when the user feels stuck or tired.",
          {"task_id": ID, "first_step": {"type": "string"}}, ["task_id", "first_step"]),
    _tool("calendar_link", "Get a link that adds a dated task to Google Calendar.",
          {"task_id": ID}, ["task_id"]),
    _tool("save_note", "Remember a note or preference the user shares.",
          {"text": {"type": "string"}}, ["text"]),
    _tool("search_notes", "Search saved notes, documents and task history.",
          {"question": {"type": "string"}}, ["question"]),
    _tool("draft_message", "Draft a message or email for the user to approve.",
          {"recipient": {"type": "string",
                         "description": "email, phone with country code, or empty"},
           "body": {"type": "string"}}, ["recipient", "body"]),
]

# Forwarded or uploaded content is untrusted: it can only create or read tasks.
UNTRUSTED_TOOLS = {"add_task", "list_tasks"}


async def complete_task(user, task_id):
    task = db.get_task(user, task_id)
    out = db.complete_task(user, task_id)
    if out["ok"]:
        await store.remember(user, f"Completed task: {task['title']}")
    return out


async def reschedule_task(user, task_id, due):
    task = db.get_task(user, task_id)
    out = db.reschedule_task(user, task_id, due)
    if out["ok"]:
        db.log_postpone(user, datetime.now(IST).hour)
        await store.remember(user, f"Postponed task: {task['title']} from {task['due']} to {due}")
    return out


def shrink_task(user, task_id, first_step):
    return db.set_first_step(user, task_id, first_step)


def delete_task(user, task_id):
    task = db.get_task(user, task_id)
    if not task:
        return {"ok": False, "error": "task not found"}
    out = db.delete_task(user, task_id)
    return {**out, "deleted": task["title"]} if out["ok"] else out


def calendar_link(user, task_id):
    task = db.get_task(user, task_id)
    if not task or not task["due"]:
        return {"error": "task not found or has no due time"}
    start = datetime.fromisoformat(task["due"]).astimezone(timezone.utc)
    dates = "/".join(t.strftime("%Y%m%dT%H%M%SZ") for t in (start, start + timedelta(minutes=30)))
    query = urlencode({"action": "TEMPLATE", "text": task["title"], "dates": dates})
    return {"url": f"https://calendar.google.com/calendar/render?{query}"}


async def save_note(user, text):
    return {"ok": await store.remember(user, text)}


async def search_notes(user, question):
    return {"notes": await store.search(user, question)}


def draft_message(user, recipient, body):
    db.set_draft(user, recipient, body)
    return {"ok": True, "note": "Not sent. The app shows the draft and asks for approval."}


FUNCTIONS = {f.__name__: f for f in
             (db.add_task, db.list_tasks, complete_task, delete_task, reschedule_task, shrink_task,
              calendar_link, save_note, search_notes, draft_message)}