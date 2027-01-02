import json
import queue
import threading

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
ALTER TABLE profiles ADD COLUMN IF NOT EXISTS lang TEXT DEFAULT 'en-IN';
ALTER TABLE events ADD COLUMN IF NOT EXISTS created TIMESTAMPTZ DEFAULT now();
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS buddy_told TEXT;
CREATE TABLE IF NOT EXISTS sprints("user" TEXT PRIMARY KEY, ends TIMESTAMPTZ);
CREATE TABLE IF NOT EXISTS buddies("user" TEXT PRIMARY KEY, code TEXT, buddy TEXT);
CREATE TABLE IF NOT EXISTS contacts("user" TEXT PRIMARY KEY, seen TIMESTAMPTZ);
ALTER TABLE contacts ADD COLUMN IF NOT EXISTS lang TEXT;
CREATE TABLE IF NOT EXISTS callers("user" TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS goals(
  id SERIAL PRIMARY KEY,
  "user" TEXT,
  title TEXT,
  horizon TEXT,
  duration_days INT DEFAULT 7,
  progress INT DEFAULT 0,
  target_date DATE,
  done BOOLEAN DEFAULT FALSE,
  created TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS friend_codes("user" TEXT PRIMARY KEY, code TEXT UNIQUE);
CREATE TABLE IF NOT EXISTS friends("user" TEXT, friend TEXT, created TIMESTAMPTZ DEFAULT now(),
  PRIMARY KEY("user", friend));
CREATE TABLE IF NOT EXISTS push_subs(
  endpoint TEXT PRIMARY KEY,
  "user" TEXT,
  p256dh TEXT,
  auth TEXT,
  created TIMESTAMPTZ DEFAULT now()
);
CREATE TABLE IF NOT EXISTS accounts(
  email TEXT PRIMARY KEY,
  "user" TEXT UNIQUE,
  password_hash TEXT,
  created TIMESTAMPTZ DEFAULT now()
);
"""
_ready_dsn: str | None = None
_pool_dsn: str | None = None
_pool: queue.LifoQueue = queue.LifoQueue(maxsize=6)
_lock = threading.Lock()


def _open_conn(dsn: str):
    return psycopg.connect(
        dsn,
        row_factory=dict_row,
        autocommit=True,
        connect_timeout=10,
        options="-c statement_timeout=8000",
    )


def _acquire(dsn: str):
    global _pool_dsn, _ready_dsn
    with _lock:
        if _pool_dsn != dsn:
            while not _pool.empty():
                try:
                    _pool.get_nowait().close()
                except Exception:
                    pass
            _pool_dsn = dsn
            _ready_dsn = None
    try:
        con = _pool.get_nowait()
        if con.closed or con.broken:
            con = _open_conn(dsn)
    except queue.Empty:
        con = _open_conn(dsn)
    return con


def _release(con, dsn: str):
    if con is None or con.closed or con.broken or _pool_dsn != dsn:
        try:
            con.close()
        except Exception:
            pass
        return
    try:
        _pool.put_nowait(con)
    except queue.Full:
        con.close()


def query(sql, params=()):
    """Run one statement using a reusable pooled connection."""
    global _ready_dsn
    dsn = env("DATABASE_URL")
    con = None
    for attempt in range(2):
        try:
            con = _acquire(dsn)
            if _ready_dsn != dsn:
                with _lock:
                    if _ready_dsn != dsn:
                        con.execute(SCHEMA)
                        _ready_dsn = dsn
            cur = con.execute(sql, params)
            result = cur.fetchall() if cur.description else cur.rowcount
            _release(con, dsn)
            return result
        except psycopg.OperationalError:
            if con is not None:
                try:
                    con.close()
                except Exception:
                    pass
                con = None
            if attempt == 1:
                raise
        except Exception:
            _release(con, dsn)
            raise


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


def delete_task(user, task_id):
    n = query('DELETE FROM tasks WHERE id=%s AND "user"=%s', (task_id, user))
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
    query('DELETE FROM friends WHERE friend=%s', (user,))
    for table in ("tasks", "history", "docs", "drafts", "events", "plans", "profiles",
                  "sprints", "buddies", "contacts", "callers", "goals", "friend_codes",
                  "friends", "push_subs", "accounts"):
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
    rows = query('SELECT name,about,wake,sleep,lang FROM profiles WHERE "user"=%s', (user,))
    if rows:
        return {**rows[0], "lang": rows[0].get("lang") or "en-IN"}
    return {"name": "", "about": "", "wake": 8, "sleep": 22, "lang": "en-IN"}


def save_profile(user, name, about, wake, sleep, lang="en-IN"):
    query('INSERT INTO profiles("user",name,about,wake,sleep,lang) VALUES (%s,%s,%s,%s,%s,%s) '
          'ON CONFLICT ("user") DO UPDATE SET '
          'name=EXCLUDED.name, about=EXCLUDED.about, wake=EXCLUDED.wake, '
          'sleep=EXCLUDED.sleep, lang=EXCLUDED.lang',
          (user, name, about, wake, sleep, lang or "en-IN"))


def done_days(user):
    """One IST date per completed task."""
    rows = query("SELECT (completed AT TIME ZONE 'Asia/Kolkata')::date AS d FROM tasks "
                 'WHERE "user"=%s AND completed IS NOT NULL', (user,))
    return [r["d"] for r in rows]


def touch(user):
    query('INSERT INTO contacts("user",seen) VALUES (%s, now()) ON CONFLICT ("user") DO UPDATE SET seen=now()',
          (user,))


def add_goal(user, title, horizon, duration_days, target_date):
    row = query(
        'INSERT INTO goals("user",title,horizon,duration_days,target_date) '
        'VALUES (%s,%s,%s,%s,%s) RETURNING id,title,horizon,duration_days,progress,target_date,done',
        (user, title, horizon, duration_days, target_date),
    )[0]
    row["target_date"] = row["target_date"].isoformat() if row["target_date"] else None
    return row


def list_goals(user):
    rows = query(
        'SELECT id,title,horizon,duration_days,progress,target_date,done '
        'FROM goals WHERE "user"=%s ORDER BY done, target_date NULLS LAST, id DESC',
        (user,),
    )
    for r in rows:
        r["target_date"] = r["target_date"].isoformat() if r["target_date"] else None
    return rows


def check_in_goal(user, goal_id, delta=1):
    rows = query(
        'UPDATE goals SET progress = LEAST(duration_days, GREATEST(0, progress + %s)), '
        'done = (LEAST(duration_days, GREATEST(0, progress + %s)) >= duration_days) '
        'WHERE id=%s AND "user"=%s '
        'RETURNING id,title,horizon,duration_days,progress,target_date,done',
        (delta, delta, goal_id, user),
    )
    if not rows:
        return None
    r = rows[0]
    r["target_date"] = r["target_date"].isoformat() if r["target_date"] else None
    return r


def complete_goal(user, goal_id):
    return query(
        'UPDATE goals SET done=TRUE, progress=duration_days WHERE id=%s AND "user"=%s',
        (goal_id, user),
    ) == 1


def delete_goal(user, goal_id):
    return query('DELETE FROM goals WHERE id=%s AND "user"=%s', (goal_id, user)) == 1


def get_or_create_friend_code(user, code):
    rows = query('SELECT code FROM friend_codes WHERE "user"=%s', (user,))
    if rows:
        return rows[0]["code"]
    query('INSERT INTO friend_codes("user",code) VALUES (%s,%s) ON CONFLICT DO NOTHING', (user, code))
    rows = query('SELECT code FROM friend_codes WHERE "user"=%s', (user,))
    return rows[0]["code"]


def add_friend_by_code(user, code):
    rows = query('SELECT "user" FROM friend_codes WHERE UPPER(code)=UPPER(%s)', (code.strip(),))
    if not rows:
        return None, "Friend code not found."
    friend = rows[0]["user"]
    if friend == user:
        return None, "You can't add yourself."
    query('INSERT INTO friends("user",friend) VALUES (%s,%s) ON CONFLICT DO NOTHING', (user, friend))
    query('INSERT INTO friends("user",friend) VALUES (%s,%s) ON CONFLICT DO NOTHING', (friend, user))
    return friend, None


def list_friends(user):
    rows = query('SELECT friend FROM friends WHERE "user"=%s ORDER BY created', (user,))
    return [r["friend"] for r in rows]


def remove_friend(user, friend):
    query('DELETE FROM friends WHERE ("user"=%s AND friend=%s) OR ("user"=%s AND friend=%s)',
          (user, friend, friend, user))


def save_push_sub(user, endpoint, p256dh, auth):
    query(
        'INSERT INTO push_subs(endpoint,"user",p256dh,auth) VALUES (%s,%s,%s,%s) '
        'ON CONFLICT (endpoint) DO UPDATE SET "user"=EXCLUDED."user", p256dh=EXCLUDED.p256dh, auth=EXCLUDED.auth',
        (endpoint, user, p256dh, auth),
    )


def list_push_subs(user):
    return query('SELECT endpoint,p256dh,auth FROM push_subs WHERE "user"=%s', (user,))


def delete_push_sub(user, endpoint):
    query('DELETE FROM push_subs WHERE "user"=%s AND endpoint=%s', (user, endpoint))


def create_account(email: str, user: str, password_hash: str):
    query(
        'INSERT INTO accounts(email,"user",password_hash) VALUES (%s,%s,%s)',
        (email.lower().strip(), user, password_hash),
    )


def get_account_by_email(email: str):
    rows = query(
        'SELECT email,"user",password_hash FROM accounts WHERE email=%s',
        (email.lower().strip(),),
    )
    return rows[0] if rows else None


def get_account_by_user(user: str):
    rows = query(
        'SELECT email,"user",password_hash,created FROM accounts WHERE "user"=%s',
        (user,),
    )
    return rows[0] if rows else None


def update_account_email(user: str, new_email: str):
    query('UPDATE accounts SET email=%s WHERE "user"=%s', (new_email.lower().strip(), user))


def update_account_password(user: str, password_hash: str):
    query('UPDATE accounts SET password_hash=%s WHERE "user"=%s', (password_hash, user))
