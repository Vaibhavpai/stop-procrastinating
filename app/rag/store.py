import logging

from app import db
from app.services import sarvam


def chunks(text, size=800, overlap=100):
    return [text[i:i + size] for i in range(0, len(text), size - overlap)][:30]


def _vec(v):
    return "[" + ",".join(map(str, v)) + "]"


async def remember(user, text):
    """Best effort: a failed embedding never blocks the user's action."""
    try:
        for part in chunks(text):
            db.query('INSERT INTO docs("user",content,embedding) VALUES (%s,%s,%s::vector)',
                     (user, part, _vec(await sarvam.embed(part))))
        return True
    except Exception:
        logging.exception("remember failed")
        return False


async def search(user, question, k=3):
    rows = db.query('SELECT content FROM docs WHERE "user"=%s '
                    'ORDER BY embedding <=> %s::vector LIMIT %s',
                    (user, _vec(await sarvam.embed(question)), k))
    return [r["content"] for r in rows]