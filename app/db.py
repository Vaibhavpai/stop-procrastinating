import json

import psycopg
from psycopg.rows import dict_row

from app.config import env

SCHEMA = """
CREATE EXTENSION IF NOT EXISTS vector;
CREATE TABLE IF NOT EXISTS tasks(id SERIAL PRIMARY KEY, "user" TEXT, title TEXT,
  steps TEXT, due TEXT, done BOOLEAN DEFAULT FALSE);
CREATE TABLE IF NOT EXISTS seen(msg_id TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS history(id SERIAL PRIMARY KEY, "user" TEXT, role TEXT, content TEXT);
CREATE TABLE IF NOT EXISTS docs(id SERIAL PRIMARY KEY, "user" TEXT, content TEXT, embedding vector);
CREATE TABLE IF NOT EXISTS drafts("user" TEXT PRIMARY KEY, recipient TEXT, body TEXT);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS nudged TEXT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS postpones INT DEFAULT 0;
ALTER TABLE history ADD COLUMN IF NOT EXISTS created TIMESTAMPTZ DEFAULT now();
CREATE TABLE IF NOT EXISTS events(id SERIAL PRIMARY KEY, "user" TEXT, hour INT);
CREATE TABLE IF NOT EXISTS plans("user" TEXT, day TEXT, PRIMARY KEY("user", day));
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS completed TIMESTAMPTZ;
CREATE TABLE IF NOT EXISTS profiles("user" TEXT PRIMARY KEY, name TEXT DEFAULT '',
  about TEXT DEFAULT '', wake INT DEFAULT 8, sleep INT DEFAULT 22);
ALTER TABLE events ADD COLUMN IF NOT EXISTS created TIMESTAMPTZ DEFAULT now();
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS buddy_told TEXT;
CREATE TABLE IF NOT EXISTS sprints("user" TEXT PRIMARY KEY, ends TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS buddies("user" TEXT PRIMARY KEY, code TEXT, buddy TEXT);
CREATE TABLE IF NOT EXISTS contacts("user" TEXT PRIMARY KEY, seen TIMESTAMPTZ);
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS lang TEXT;
CREATE TABLE IF NOT EXISTS callers("user" TEXT PRIMARY KEY);
"""
_ready = False


def query(sql, params=()):
    """Run one statement; returns rows (dicts) or the affected row count."""
    global _ready
    with psycopg.connect(env("DATABASE_URL"), row_factory=dict_row) as con:
        if not _ready:
            con.execute(SCHEMA)
            _ready = True
        cur = con.execute(sql, params)
        return cur.fetchall() if cur.description else cur.rowcount


def first_time(msg_id):
    return query("INSERT INTO seen VALUES (%s) ON CONFLICT DO NOTHING", (msg_id,)) == 1


def add_task(user, title, steps, due=None):
    row = query('INSERT INTO tasks("user",title,steps,due) VALUES (%s,%s,%s,%s) RETURNING id',
                (user, title, json.dumps(steps, ensure_ascii=False), due))[0]
    return {"id": row["id"], "title": title, "steps": steps, "due": due}


def list_tasks(user):
    rows = query('SELECT id,title,steps,due FROM tasks WHERE "user"=%s AND NOT done ORDER BY id',
                 (user,))
    return [{**r, "steps": json.loads(r["steps"])} for r in rows]


def get_task(user, task_id):
    rows = query('SELECT title,due FROM tasks WHERE id=%s AND "user"=%s', (task_id, user))
    return rows[0] if rows else None


def complete_task(user, task_id):
    n = query('UPDATE tasks SET done=TRUE, completed=now() WHERE id=%s AND "user"=%s', (task_id, user))
    return {"ok": n == 1}


def reschedule_task(user, task_id, due):
    n = query('UPDATE tasks SET due=%s, postpones=postpones+1 WHERE id=%s AND "user"=%s', (due, task_id, user))
    return {"ok": n == 1}


def add_history(user, role, content):
    query('INSERT INTO history("user",role,content) VALUES (%s,%s,%s)', (user, role, content))


def recent_history(user, limit=10):
    rows = query('SELECT role,content FROM history WHERE "user"=%s ORDER BY id DESC LIMIT %s',
                 (user, limit))
    return rows[::-1]


def set_draft(user, recipient, body):
    query('INSERT INTO drafts VALUES (%s,%s,%s) ON CONFLICT ("user") DO UPDATE '
          'SET recipient=EXCLUDED.recipient, body=EXCLUDED.body', (user, recipient, body))


def get_draft(user):
    rows = query('SELECT recipient,body FROM drafts WHERE "user"=%s', (user,))
    return rows[0] if rows else None


def clear_draft(user):
    query('DELETE FROM drafts WHERE "user"=%s', (user,))


def delete_user(user):
    query('DELETE FROM buddies WHERE buddy=%s', (user,))
    for table in ("tasks", "history", "docs", "drafts", "events", "plans", "profiles", "sprints", "buddies", "contacts", "callers"):
        query(f'DELETE FROM {table} WHERE "user"=%s', (user,))


def set_first_step(user, task_id, step):
    task = next((t for t in list_tasks(user) if t["id"] == task_id), None)
    if not task:
        return {"ok": False}
    steps = json.dumps([step, *task["steps"]], ensure_ascii=False)
    query('UPDATE tasks SET steps=%s WHERE id=%s AND "user"=%s', (steps, task_id, user))
    return {"ok": True}


def log_postpone(user, hour):
    query('INSERT INTO events("user",hour) VALUES (%s,%s)', (user, hour))


def skip_hour(user, minimum=3):
    rows = query('SELECT hour, count(*) AS n FROM events WHERE "user"=%s '
                 'GROUP BY hour ORDER BY n DESC LIMIT 1', (user,))
    return rows[0]["hour"] if rows and rows[0]["n"] >= minimum else None


def reachable_users():
    """Users inside WhatsApp's 24-hour free-form window (1 hour of margin)."""
    rows = query("SELECT DISTINCT \"user\" FROM history WHERE role='user' "
                 "AND created > now() - interval '23 hours' UNION "
                 "SELECT \"user\" FROM contacts WHERE seen > now() - interval '23 hours'")
    return [r["user"] for r in rows]


def pending_nudges(user):
    return query('SELECT id,title,steps,due,postpones FROM tasks WHERE "user"=%s AND NOT done '
                 'AND due IS NOT NULL AND nudged IS DISTINCT FROM due', (user,))


def mark_nudged(task_id, due):
    query("UPDATE tasks SET nudged=%s WHERE id=%s", (due, task_id))


def claim_plan(user, day):
    return query("INSERT INTO plans VALUES (%s,%s) ON CONFLICT DO NOTHING", (user, day)) == 1


def last_user_text(user):
    rows = query('SELECT content FROM history WHERE "user"=%s AND role=\'user\' '
                 "AND content <> '[shared content]' ORDER BY id DESC LIMIT 1", (user,))
    return rows[0]["content"] if rows else ""


def get_profile(user):
    rows = query('SELECT name,about,wake,sleep FROM profiles WHERE "user"=%s', (user,))
    return rows[0] if rows else {"name": "", "about": "", "wake": 8, "sleep": 22}


def save_profile(user, name, about, wake, sleep):
    query('INSERT INTO profiles VALUES (%s,%s,%s,%s,%s) ON CONFLICT ("user") DO UPDATE SET '
          'name=EXCLUDED.name, about=EXCLUDED.about, wake=EXCLUDED.wake, sleep=EXCLUDED.sleep',
          (user, name, about, wake, sleep))


def done_days(user):
    """One IST date per completed task."""
    rows = query("SELECT (completed AT TIME ZONE 'Asia/Kolkata')::date AS d FROM tasks "
                 'WHERE "user"=%s AND completed IS NOT NULL', (user,))
    return [r["d"] for r in rows]


def touch(user):
    query('INSERT INTO contacts("user",seen) VALUES (%s, now()) ON CONFLICT ("user") DO UPDATE SET seen=now()',
          (user,))