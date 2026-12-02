from django.core.management.base import BaseCommand
from django.utils import timezone

from apps.projects.services import due_reminders


class Command(BaseCommand):
    help = "Remind assignees about issues due tomorrow or overdue since yesterday. Run once a day (cron or Celery beat)."

    def handle(self, *args, **options):
        sent = due_reminders(timezone.localdate())
        self.stdout.write(self.style.SUCCESS(f"Sent {sent} reminder(s)."))
