from celery import shared_task
from django.utils import timezone


@shared_task
def send_due_reminders():
    """Daily (Celery beat): due-tomorrow and first-day-overdue reminders."""
    from .services import due_reminders

    return due_reminders(timezone.localdate())
