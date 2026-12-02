from celery import shared_task
from django.conf import settings
from django.core.mail import send_mail


@shared_task(autoretry_for=(Exception,), retry_backoff=True, max_retries=3)
def send_email_task(subject, body, recipients):
    send_mail(subject, body, settings.DEFAULT_FROM_EMAIL, recipients)


@shared_task
def send_notification_email(notification_id):
    from .models import Notification

    n = Notification.objects.select_related("recipient").filter(pk=notification_id).first()
    if not n or not n.recipient.is_active:
        return
    link = f"{settings.FRONTEND_URL}{n.link}" if n.link else settings.FRONTEND_URL
    body = f"{n.message}\n\nOpen: {link}" if n.message else f"Open: {link}"
    body += f"\n\nChange what Anvayo Tracker emails you: {settings.FRONTEND_URL}/settings/notifications"
    send_email_task.delay(n.title, body, [n.recipient.email])


@shared_task
def send_push_notification(notification_id):
    """Send one notification to every browser the recipient subscribed. Returns how many accepted it."""
    from . import push
    from .models import Notification, NotificationSettings

    n = Notification.objects.select_related("recipient", "actor").filter(pk=notification_id).first()
    if not n or not n.recipient.is_active or not push.enabled():
        return 0
    unread = Notification.objects.filter(recipient=n.recipient, is_read=False).count()
    payload = push.payload_for(n, sound=NotificationSettings.of(n.recipient).sound, unread=unread)
    urgency = "high" if n.important or n.category in ("bug", "task") else "normal"
    return sum(push.send(sub, payload, urgency) for sub in n.recipient.push_subscriptions.all())


@shared_task
def send_test_push(user_id, payload):
    """A delayed test push, so people can close or minimise the browser before it arrives."""
    from . import push
    from .models import PushSubscription

    return sum(push.send(s, payload, "high") for s in PushSubscription.objects.filter(user_id=user_id))
