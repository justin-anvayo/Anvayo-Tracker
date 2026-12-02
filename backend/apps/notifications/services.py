"""
notify() is the one entry point for telling an employee something.

It saves the notification (the history in the notification center), then after the DB transaction
commits it:
  - pushes it live over the WebSocket to every open Tracker tab of that person;
  - queues a browser push (Celery) when they are not looking at Tracker right now;
  - queues an email (Celery) if they want one.
A rolled-back change never notifies anyone, and nobody is ever notified about their own action.
"""
from asgiref.sync import async_to_sync
from channels.layers import get_channel_layer
from django.core.cache import cache
from django.db import transaction

from .models import EVENTS, Notification, NotificationPreference, NotificationSettings, PushSubscription, category_of
from .serializers import NotificationSerializer

PRESENCE_TTL = 45  # seconds; open tabs re-confirm every 20 s while visible and focused


def user_group(user_id) -> str:
    return f"user_{user_id}"


def presence_key(user_id) -> str:
    return f"notif:present:{user_id}"


def is_present(user_id) -> bool:
    """True when a tab of this person reported being visible and focused in the last PRESENCE_TTL seconds."""
    return bool(cache.get(presence_key(user_id)))


def channels_for(recipient, verb) -> dict:
    """Which channels this event reaches for this person: master switches AND the event's own switches."""
    meta = EVENTS.get(verb, {})
    master = NotificationSettings.of(recipient)
    pref = NotificationPreference.objects.filter(user=recipient, event=verb).first()
    in_app = pref.in_app if pref else True
    email = pref.email if pref else meta.get("email", False)
    push = pref.push if pref and pref.push is not None else meta.get("push", False)
    if meta.get("important"):
        in_app = True  # important administrative updates can't be muted in the app
    return {
        "in_app": in_app and (master.in_app or meta.get("important", False)),
        "push": push and master.push,
        "email": email and master.email,
        "sound": master.sound,
    }


def notify(recipient, verb, title, message="", link="", actor=None):
    if recipient is None or not recipient.is_active:
        return None
    if actor is not None and actor.pk == recipient.pk:
        return None  # never notify people about their own actions

    ch = channels_for(recipient, verb)
    if not (ch["in_app"] or ch["push"] or ch["email"]):
        return None

    notification = Notification.objects.create(
        recipient=recipient, actor=actor, verb=verb, category=category_of(verb), title=title[:255],
        message=message, link=link,
        is_read=not ch["in_app"],  # not shown in the app: keep for history, don't count as unread
    )

    def after_commit():
        if ch["in_app"]:
            payload = dict(NotificationSerializer(notification).data)
            async_to_sync(get_channel_layer().group_send)(
                user_group(recipient.pk), {"type": "notify", "data": payload, "sound": ch["sound"]}
            )
        # Someone looking at Tracker already gets the toast (and sound); don't buzz their device as well.
        # Without in-app, push is the only alert, so send it regardless.
        if ch["push"] and not (ch["in_app"] and is_present(recipient.pk)) \
                and PushSubscription.objects.filter(user=recipient).exists():
            from .tasks import send_push_notification

            send_push_notification.delay(notification.pk)
        if ch["email"]:
            from .tasks import send_notification_email

            send_notification_email.delay(notification.pk)

    transaction.on_commit(after_commit)
    return notification


def notify_many(recipients, verb, title, **kwargs):
    """notify() for a set of people (duplicates and None dropped)."""
    return [n for n in (notify(r, verb, title, **kwargs) for r in {r for r in recipients if r is not None}) if n]


def push_unread_count(user):
    count = Notification.objects.filter(recipient=user, is_read=False).count()
    async_to_sync(get_channel_layer().group_send)(
        user_group(user.pk), {"type": "unread_count", "count": count}
    )


def people_admins():
    """Active people who manage employees (HR and Super Admin): they hear about joiners and leavers."""
    from apps.accounts.models import User
    from apps.accounts.rbac import ROLE_PERMISSIONS, P

    roles = [r for r, perms in ROLE_PERMISSIONS.items() if P.MANAGE_EMPLOYEES in perms]
    return User.objects.filter(is_active=True, role__in=roles)
