from django.conf import settings
from django.contrib.auth.tokens import default_token_generator
from django.db import transaction
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode

from apps.notifications.tasks import send_email_task


def build_invite_link(user) -> str:
    uid = urlsafe_base64_encode(force_bytes(user.pk))
    token = default_token_generator.make_token(user)
    return f"{settings.FRONTEND_URL}/set-password?uid={uid}&token={token}"


def send_invite(user) -> None:
    """Email the employee a link to set their password (sent after the DB commit)."""
    link = build_invite_link(user)
    subject = "You're invited to Anvayo Tracker"
    body = (
        f"Hi {user.first_name},\n\n"
        f"An account has been created for you. Set your password here:\n{link}\n\n"
        "The link stops working once you've used it."
    )
    transaction.on_commit(lambda: send_email_task.delay(subject, body, [user.email]))
