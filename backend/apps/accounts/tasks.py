from celery import shared_task
from django.core.management import call_command


@shared_task
def flush_expired_tokens():
    """Drop refresh tokens (and their blacklist rows) that have expired anyway; keeps the tables small."""
    call_command("flushexpiredtokens")
