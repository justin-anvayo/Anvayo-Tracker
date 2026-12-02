import secrets

from django.conf import settings
from django.db import models


def new_token():
    return secrets.token_urlsafe(32)


class CalendarFeed(models.Model):
    """Secret token for a user's read-only iCal subscription. Resetting it revokes old links."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="calendar_feed")
    token = models.CharField(max_length=64, unique=True, default=new_token)
    created_at = models.DateTimeField(auto_now_add=True)
