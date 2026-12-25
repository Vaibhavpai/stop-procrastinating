"""SQLite for Phase 1; moves to Postgres + pgvector in Phase 2."""
import json
import sqlite3
from contextlib import contextmanager

from app.config import env


@contextmanager
def connect():
    con = sqlite3.connect(env("DB_PATH", "data.db"), timeout=10)
    con.row_factory = sqlite3.Row
    con.executescript("""
    CREATE TABLE IF NOT EXISTS tasks(id INTEGER PRIMARY KEY, user TEXT, title TEXT,
      steps TEXT, due TEXT, done INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS seen(msg_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS history(id INTEGER PRIMARY KEY, user TEXT, role TEXT, content TEXT);
    """)
    try:
        with con:
            yield con
    finally:
        con.close()


def first_time(msg_id: str) -> bool:
    with connect() as c:
        return c.execute("INSERT OR IGNORE INTO seen VALUES (?)", (msg_id,)).rowcount == 1


def add_task(user, title, steps, due=None):
    with connect() as c:
        cur = c.execute("INSERT INTO tasks(user,title,steps,due) VALUES (?,?,?,?)",
                        (user, title, json.dumps(steps, ensure_ascii=False), due))
        return {"id": cur.lastrowid, "title": title, "steps": steps, "due": due}


def list_tasks(user):
    with connect() as c:
        rows = c.execute("SELECT id,title,steps,due FROM tasks WHERE user=? AND done=0",
                         (user,)).fetchall()
    return [{**dict(r), "steps": json.loads(r["steps"])} for r in rows]


def complete_task(user, task_id):
    with connect() as c:
        n = c.execute("UPDATE tasks SET done=1 WHERE id=? AND user=?", (task_id, user)).rowcount
    return {"ok": n == 1}


def reschedule_task(user, task_id, due):
    with connect() as c:
        n = c.execute("UPDATE tasks SET due=? WHERE id=? AND user=?", (due, task_id, user)).rowcount
    return {"ok": n == 1}


def add_history(user, role, content):
    with connect() as c:
        c.execute("INSERT INTO history(user,role,content) VALUES (?,?,?)", (user, role, content))


def recent_history(user, limit=10):
    with connect() as c:
        rows = c.execute("SELECT role,content FROM history WHERE user=? ORDER BY id DESC LIMIT ?",
                         (user, limit)).fetchall()
    return [dict(r) for r in reversed(rows)]
