"""Daily motivational quote (ZenQuotes API, cached per day, local fallback)."""
import logging
import threading

import httpx

QUOTES = [
    ("Start badly. Starting beats planning every single time.", "Lock In"),
    ("Two minutes of action breaks hours of overthinking.", "Lock In"),
    ("You don't need motivation to open the first page.", "Lock In"),
    ("Small steps done today beat huge plans left for Monday.", "Lock In"),
    ("Done is louder than perfect.", "Lock In"),
    ("Your future self is watching what you do in the next 10 minutes.", "Lock In"),
    ("Shrink the task until starting feels easy.", "Lock In"),
    ("Consistency builds streaks. Streaks build identity.", "Lock In"),
    ("Don't break the chain — even one tiny win counts today.", "Lock In"),
    ("Momentum arrives after you begin, not before.", "Lock In"),
    ("Pick one thing. Finish it before scrolling.", "Lock In"),
    ("Action cures anxiety. Take the first tiny step now.", "Lock In"),
]

_cache: dict[str, str] = {}
_lock = threading.Lock()


def _fetch_zenquote() -> str | None:
    try:
        r = httpx.get("https://zenquotes.io/api/today", timeout=3.0)
        r.raise_for_status()
        data = r.json()
        if isinstance(data, list) and data and data[0].get("q"):
            text = data[0]["q"].strip()
            author = (data[0].get("a") or "").strip()
            return f"{text} — {author}" if author and author.lower() != "unknown" else text
    except Exception:
        logging.warning("zenquotes fetch failed; using local quote fallback")
    return None


def daily_quote(day) -> str:
    key = day.isoformat()
    if key in _cache:
        return _cache[key]
    with _lock:
        if key in _cache:
            return _cache[key]
        quote = _fetch_zenquote()
        if not quote:
            text, _ = QUOTES[day.toordinal() % len(QUOTES)]
            quote = text
        _cache.clear()
        _cache[key] = quote
        return quote
