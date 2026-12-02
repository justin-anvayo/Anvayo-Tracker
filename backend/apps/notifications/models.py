from django.conf import settings
from django.db import models

# Categories group events in the notification center and on the settings page.
CATEGORIES = {
    "task": "Tasks",
    "bug": "Bugs",
    "hr": "People",
    "leave": "Leave",
    "timesheet": "Timesheets",
    "system": "Company",
}

# Every event that can notify someone.
#   email / push: the default when the person hasn't chosen.
#   important: can't be switched off in the app, and is sent with high urgency.
EVENTS = {
    # ---- tasks
    "issue_assigned": {"category": "task", "label": "A task is assigned to me", "email": True, "push": True},
    "issue_reassigned": {"category": "task", "label": "A task of mine is reassigned to someone else", "email": False, "push": True},
    "issue_updated": {"category": "task", "label": "Tasks I'm on are changed", "email": False, "push": False},
    "issue_commented": {"category": "task", "label": "Someone comments on my tasks", "email": False, "push": True},
    "issue_status_changed": {"category": "task", "label": "Tasks I'm on change status", "email": False, "push": False},
    "issue_completed": {"category": "task", "label": "A task I'm on is completed", "email": False, "push": True},
    "issue_collaborator": {"category": "task", "label": "I'm added to a task as a collaborator", "email": False, "push": True},
    "issue_unblocked": {"category": "task", "label": "Something blocking my task is finished", "email": False, "push": True},
    "issue_due_soon": {"category": "task", "label": "My task's deadline is approaching", "email": True, "push": True},
    "issue_overdue": {"category": "task", "label": "My task is overdue", "email": True, "push": True},
    # ---- bugs
    "bug_assigned": {"category": "bug", "label": "A bug is assigned to me", "email": True, "push": True},
    "bug_reassigned": {"category": "bug", "label": "A bug I'm on is reassigned", "email": False, "push": True},
    "bug_commented": {"category": "bug", "label": "Someone comments on my bugs", "email": False, "push": True},
    "bug_in_progress": {"category": "bug", "label": "A developer starts fixing a bug I reported", "email": False, "push": False},
    "bug_ready_for_qa": {"category": "bug", "label": "A bug is fixed and submitted for QA", "email": True, "push": True},
    "bug_reopened": {"category": "bug", "label": "QA reopens a bug I fixed", "email": True, "push": True},
    "bug_verified": {"category": "bug", "label": "A bug I fixed is verified and closed", "email": False, "push": True},
    "bug_status_changed": {"category": "bug", "label": "Other status changes on my bugs", "email": False, "push": False},
    # ---- people
    "employee_registered": {"category": "hr", "label": "A new employee is registered", "email": True, "push": False},
    "employee_joined": {"category": "hr", "label": "A new employee activates their account", "email": False, "push": False},
    "employee_resigned": {"category": "hr", "label": "An employee resigns", "email": True, "push": True},
    "welcome": {"category": "hr", "label": "Welcome message", "email": False, "push": False},
    "team_member_joined": {"category": "hr", "label": "Someone joins my team", "email": False, "push": True},
    "team_member_leaving": {"category": "hr", "label": "Someone on my team resigns", "email": True, "push": True},
    "manager_changed": {"category": "hr", "label": "My manager changes", "email": True, "push": True},
    "role_changed": {"category": "hr", "label": "My role changes", "email": True, "push": True},
    "job_changed": {"category": "hr", "label": "My department or designation changes", "email": True, "push": False},
    # ---- leave
    "leave_requested": {"category": "leave", "label": "Someone submits leave for me to approve", "email": True, "push": True},
    "leave_decided": {"category": "leave", "label": "My leave is approved or rejected", "email": True, "push": True},
    "leave_cancelled": {"category": "leave", "label": "Leave I'm involved in is cancelled", "email": True, "push": True},
    "leave_pending_reminder": {"category": "leave", "label": "Daily reminder: leave waiting for my approval", "email": True, "push": False},
    # ---- timesheets
    "timesheet_submitted": {"category": "timesheet", "label": "Someone submits a timesheet to me", "email": False, "push": True},
    "timesheet_approved": {"category": "timesheet", "label": "My timesheet is approved", "email": False, "push": True},
    "timesheet_returned": {"category": "timesheet", "label": "My timesheet is rejected and returned for correction", "email": True, "push": True},
    "timesheet_comment": {"category": "timesheet", "label": "Someone comments on a timesheet I'm on", "email": False, "push": True},
    "timesheet_corrected": {"category": "timesheet", "label": "An administrator reopens or corrects my timesheet", "email": True, "push": True},
    "timesheet_missing": {"category": "timesheet", "label": "Reminder: my last week's timesheet isn't submitted", "email": True, "push": True},
    "timesheet_missing_team": {"category": "timesheet", "label": "Reminder: my team's timesheets aren't submitted", "email": False, "push": False},
    "timesheet_pending_reminder": {"category": "timesheet", "label": "Daily reminder: timesheets waiting for my approval", "email": True, "push": False},
    # ---- company
    "announcement": {"category": "system", "label": "Company and department announcements", "email": True, "push": True},
    "admin_update": {"category": "system", "label": "Important administrative updates", "email": True, "push": True, "important": True},
}


def category_of(verb: str) -> str:
    return EVENTS.get(verb, {}).get("category", "system")


class Notification(models.Model):
    recipient = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notifications")
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    verb = models.CharField(max_length=50)
    category = models.CharField(max_length=20, default="system", db_index=True)
    title = models.CharField(max_length=255)
    message = models.TextField(blank=True)
    link = models.CharField(max_length=255, blank=True)
    is_read = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]
        indexes = [
            models.Index(fields=["recipient", "is_read"]),
            models.Index(fields=["recipient", "category", "-created_at"]),
        ]

    def __str__(self):
        return f"{self.recipient} · {self.title}"

    @property
    def important(self) -> bool:
        return bool(EVENTS.get(self.verb, {}).get("important"))


class NotificationSettings(models.Model):
    """Master switches per person. An event reaches a channel only if both this and the event's switch are on."""

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notification_settings")
    in_app = models.BooleanField(default=True)
    push = models.BooleanField(default=True)
    email = models.BooleanField(default=True)
    sound = models.BooleanField(default=True)

    @classmethod
    def of(cls, user):
        return cls.objects.filter(user=user).first() or cls(user=user)


class NotificationPreference(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="notification_preferences")
    event = models.CharField(max_length=50)
    in_app = models.BooleanField(default=True)
    email = models.BooleanField(default=False)
    push = models.BooleanField(null=True, blank=True, help_text="Empty = the event's default")

    class Meta:
        constraints = [models.UniqueConstraint(fields=["user", "event"], name="unique_pref_per_event")]


class PushSubscription(models.Model):
    """One browser profile on one device that agreed to receive push messages (Web Push API)."""

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="push_subscriptions")
    endpoint = models.URLField(max_length=1000, unique=True)
    p256dh = models.CharField(max_length=200)
    auth = models.CharField(max_length=100)
    user_agent = models.CharField(max_length=300, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)
    last_success_at = models.DateTimeField(null=True, blank=True)
    last_error = models.CharField(max_length=300, blank=True)
    failures = models.PositiveSmallIntegerField(default=0)

    class Meta:
        ordering = ["-created_at"]

    def __str__(self):
        return f"{self.user} · {self.device_label}"

    @property
    def device_label(self) -> str:
        ua = self.user_agent
        browser = next((b for k, b in [("Edg/", "Edge"), ("OPR/", "Opera"), ("Firefox/", "Firefox"), ("Chrome/", "Chrome"),
                                       ("Safari/", "Safari")] if k in ua), "Browser")
        system = next((s for k, s in [("iPhone", "iPhone"), ("iPad", "iPad"), ("Android", "Android"), ("Mac OS X", "macOS"),
                                      ("Windows", "Windows"), ("Linux", "Linux")] if k in ua), "")
        return f"{browser} on {system}" if system else browser
