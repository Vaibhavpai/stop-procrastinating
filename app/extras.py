"""Focus sprints, weekly recap, accountability buddy."""
import secrets
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from app import db

IST = ZoneInfo("Asia/Kolkata")
SPRINT_MINUTES = 10


def recap(user, now=None):
    today = (now or datetime.now(IST)).date()
    done = sum(today - timedelta(days=6) <= d <= today for d in db.done_days(user))
    dodged = db.query('SELECT count(*) AS n FROM events WHERE "user"=%s '
                      "AND created > now() - interval '7 days'", (user,))[0]["n"]
    from app.web import streak  # local import avoids a cycle
    return (f"Your week: {done} done, {dodged} postponed, {len(db.list_tasks(user))} open. "
            f"Streak: {streak(db.done_days(user), today)} days.")


def command(user, word):
    """Returns a reply, or None if the text isn't one of these commands."""
    if word in ("start", "focus"):
        db.query('INSERT INTO sprints VALUES (%s, %s) ON CONFLICT ("user") DO UPDATE '
                 'SET ends=EXCLUDED.ends',
                 (user, datetime.now(IST) + timedelta(minutes=SPRINT_MINUTES)))
        return f"{SPRINT_MINUTES} minutes starts now. Phone down. I'll check in."
    if word == "recap":
        return recap(user)
    if word == "buddy":
        code = secrets.token_hex(4)
        db.query('INSERT INTO buddies VALUES (%s,%s,NULL) ON CONFLICT ("user") DO UPDATE '
                 'SET code=EXCLUDED.code, buddy=NULL', (user, code))
        return (f"Ask your friend to send me: accept {code}\n"
                "They will see the names of tasks you're 2 hours late on. Send 'stop buddy' to end.")
    if word.startswith("accept "):
        n = db.query('UPDATE buddies SET buddy=%s, code=NULL WHERE code=%s AND "user"<>%s',
                     (user, word.split()[1], user))
        return ("You're now their buddy. Send 'stop buddy' to leave." if n
                else "That code isn't valid.")
    if word == "stop buddy":
        db.query('DELETE FROM buddies WHERE "user"=%s OR buddy=%s', (user, user))
        return "Buddy link removed."
    return None


async def end_sprints(now, send):
    for row in db.query('DELETE FROM sprints WHERE ends <= %s RETURNING "user"', (now,)):
        await send(row["user"], "Time's up. Did you finish? Reply done, or start for 10 more.")


async def weekly_recaps(now, send):
    if now.weekday() != 6:  # Sunday
        return
    for user in db.reachable_users():
        if now.hour == db.get_profile(user)["wake"] and db.claim_plan(
                user, f"recap-{now.date()}"):
            await send(user, recap(user, now))


async def alert_buddies(now, send):
    reachable = set(db.reachable_users())
    for link in db.query('SELECT "user", buddy FROM buddies WHERE buddy IS NOT NULL'):
        profile = db.get_profile(link["buddy"])
        if link["buddy"] not in reachable or not profile["wake"] <= now.hour < profile["sleep"]:
            continue
        rows = db.query('SELECT id,title,due FROM tasks WHERE "user"=%s AND NOT done '
                        'AND nudged = due AND buddy_told IS DISTINCT FROM due', (link["user"],))
        for task in rows:
            due = datetime.fromisoformat(task["due"])
            due = due if due.tzinfo else due.replace(tzinfo=IST)
            if now - due >= timedelta(hours=2):
                db.query("UPDATE tasks SET buddy_told=%s WHERE id=%s", (task["due"], task["id"]))
                name = db.get_profile(link["user"])["name"] or "Your friend"
                await send(link["buddy"], f"{name} hasn't done '{task['title']}' yet. "
                                          "A quick message from you might help.")