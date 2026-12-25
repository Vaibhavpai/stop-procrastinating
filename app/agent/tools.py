from app import db


def _tool(name, description, props, required):
    return {"type": "function", "function": {"name": name, "description": description,
            "parameters": {"type": "object", "properties": props, "required": required}}}


ID = {"type": "integer"}
DUE = {"type": "string", "description": "ISO 8601 datetime with +05:30"}

SCHEMAS = [
    _tool("add_task", "Save a new task broken into small steps.",
          {"title": {"type": "string"},
           "steps": {"type": "array", "items": {"type": "string"},
                     "description": "3 concrete steps; the first takes under 5 minutes"},
           "due": DUE}, ["title", "steps"]),
    _tool("list_tasks", "List open tasks.", {}, []),
    _tool("complete_task", "Mark a task done.", {"task_id": ID}, ["task_id"]),
    _tool("reschedule_task", "Change a task's due time.",
          {"task_id": ID, "due": DUE}, ["task_id", "due"]),
]

FUNCTIONS = {f.__name__: f for f in
             (db.add_task, db.list_tasks, db.complete_task, db.reschedule_task)}
