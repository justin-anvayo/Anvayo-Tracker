from django.core.management.base import BaseCommand

from apps.timesheets.services import remind_missing, remind_pending_approvals


class Command(BaseCommand):
    help = "Send missing-timesheet reminders (for last week) and pending-approval reminders now."

    def add_arguments(self, parser):
        parser.add_argument("--only", choices=["missing", "approvals"])

    def handle(self, *args, only=None, **opts):
        if only in (None, "missing"):
            self.stdout.write(f"Missing timesheets: reminded {remind_missing()} people.")
        if only in (None, "approvals"):
            self.stdout.write(f"Pending approvals: sent {remind_pending_approvals()} reminders.")
