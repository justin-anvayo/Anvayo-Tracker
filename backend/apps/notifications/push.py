"""
Browser push (Web Push API, RFC 8030) with VAPID (RFC 8292) and payload encryption (RFC 8291).

The server never talks to a browser directly: it hands an encrypted message to the push service the
browser chose (Google FCM for Chrome/Edge, Mozilla autopush for Firefox, Apple for Safari), which keeps
it for up to PUSH_TTL_SECONDS and delivers it when the device is online. Delivery is best effort:
nothing arrives if the person blocked notifications, the browser is fully quit on some systems, the
device is offline past the TTL, or the OS is in Do Not Disturb / Focus mode.
"""
import base64
import json
import logging
from functools import lru_cache
from urllib.parse import urlparse

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from django.conf import settings
from django.utils import timezone

log = logging.getLogger(__name__)


def b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def generate_keys() -> dict:
    key = ec.generate_private_key(ec.SECP256R1())
    private = key.private_numbers().private_value.to_bytes(32, "big")
    public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    return {"public_key": b64url(public), "private_key": b64url(private)}


@lru_cache(maxsize=1)
def vapid_keys() -> dict:
    """Keys from the environment; in local dev, a pair created once and kept in backend/.vapid.json."""
    if settings.VAPID_PUBLIC_KEY and settings.VAPID_PRIVATE_KEY:
        return {"public_key": settings.VAPID_PUBLIC_KEY, "private_key": settings.VAPID_PRIVATE_KEY}
    path = settings.VAPID_KEY_FILE
    if path.exists():
        return json.loads(path.read_text())
    if not settings.DEBUG:
        return {}  # production must set real, stable keys; push is simply off until then
    keys = generate_keys()
    path.write_text(json.dumps(keys))
    path.chmod(0o600)
    return keys


def enabled() -> bool:
    return bool(vapid_keys())


def allowed_endpoint(endpoint: str) -> bool:
    """Only https URLs on known push services. Stops a forged subscription turning the server into a proxy."""
    u = urlparse(endpoint)
    if u.scheme != "https" or not u.hostname:
        return False
    host = u.hostname.lower()
    return any(host == h or (h.startswith(".") and host.endswith(h)) for h in settings.PUSH_ALLOWED_HOSTS)


def payload_for(n, sound: bool, unread: int) -> dict:
    body = n.message or (f"from {n.actor.full_name}" if n.actor_id and n.actor else "")
    return {
        "id": n.pk,
        "title": n.title[:120],
        "body": body[:240],
        "url": n.link or "/notifications",
        "tag": f"tracker-{n.pk}",
        "category": n.category,
        "important": n.important,
        "silent": not sound,
        "unread": unread,
    }


def send(sub, payload: dict, urgency: str = "normal") -> bool:
    """Deliver to one subscription. Returns True on success; removes subscriptions the push service says are gone."""
    from pywebpush import WebPushException, webpush

    if not allowed_endpoint(sub.endpoint):
        sub.delete()
        return False
    keys = vapid_keys()
    try:
        webpush(
            subscription_info={"endpoint": sub.endpoint, "keys": {"p256dh": sub.p256dh, "auth": sub.auth}},
            data=json.dumps(payload),
            vapid_private_key=keys["private_key"],
            vapid_claims={"sub": settings.VAPID_SUBJECT},
            ttl=settings.PUSH_TTL_SECONDS,
            headers={"Urgency": urgency},
            timeout=10,
        )
    except WebPushException as e:
        code = getattr(e.response, "status_code", None)
        if code in (404, 410):  # unsubscribed, expired, or the browser profile was removed
            sub.delete()
        else:
            sub.failures += 1
            sub.last_error = f"{code or ''} {e}"[:300]
            if sub.failures >= 10:  # keeps failing for days: stop trying
                sub.delete()
            else:
                sub.save(update_fields=["failures", "last_error"])
        log.info("push to %s failed: %s", sub.pk, code)
        return False
    except Exception as e:  # network trouble: try again next time
        sub.failures += 1
        sub.last_error = str(e)[:300]
        sub.save(update_fields=["failures", "last_error"])
        return False
    sub.failures = 0
    sub.last_error = ""
    sub.last_success_at = timezone.now()
    sub.save(update_fields=["failures", "last_error", "last_success_at"])
    return True
