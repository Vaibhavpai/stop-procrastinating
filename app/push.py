"""Web Push delivery using VAPID keys (works even when the browser tab is closed)."""
import json
import logging

from app import db
from app.config import env

try:
    from pywebpush import WebPushException, webpush
except ImportError:  # pragma: no cover
    WebPushException = Exception
    webpush = None


def configured() -> bool:
    return bool(webpush and env("VAPID_PUBLIC_KEY") and env("VAPID_PRIVATE_KEY"))


def public_key() -> str:
    return env("VAPID_PUBLIC_KEY")


def notify(user: str, title: str, body: str, url: str = "/dashboard") -> int:
    """Send a Web Push notification to all saved browser subscriptions for a user."""
    if not configured():
        return 0
    subs = db.list_push_subs(user)
    if not subs:
        return 0
    sent = 0
    payload = json.dumps({"title": title, "body": body[:300], "url": url})
    claims = {"sub": env("VAPID_SUBJECT", "mailto:admin@lockin.app")}
    private_key = env("VAPID_PRIVATE_KEY").replace("\\n", "\n")
    for sub in subs:
        info = {
            "endpoint": sub["endpoint"],
            "keys": {"p256dh": sub["p256dh"], "auth": sub["auth"]},
        }
        try:
            webpush(subscription_info=info, data=payload, vapid_private_key=private_key, vapid_claims=claims)
            sent += 1
        except WebPushException as exc:
            status = getattr(getattr(exc, "response", None), "status_code", None)
            if status in (404, 410):
                db.delete_push_sub(user, sub["endpoint"])
            else:
                logging.warning("web push failed for %s: %s", sub["endpoint"][:40], exc)
        except Exception:
            logging.exception("unexpected web push error")
    return sent
