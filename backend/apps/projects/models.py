import os

from django.conf import settings
from django.core.files.storage import FileSystemStorage
from django.core.validators import RegexValidator
from django.db import models, transaction
from django.db.models import F, Max
from django.utils import timezone
from django.utils.deconstruct import deconstructible


class Priority(models.IntegerChoices):
    LOWEST = 1, "Lowest"
    LOW = 2, "Low"
    MEDIUM = 3, "Medium"
    HIGH = 4, "High"
    HIGHEST = 5, "Highest"


# Task statuses. "done" keeps its old value so existing data and links still work; it reads "Completed".
class Status(models.TextChoices):
    BACKLOG = "backlog", "Backlog"
    TODO = "todo", "To Do"
    IN_PROGRESS = "in_progress", "In Progress"
    IN_REVIEW = "in_review", "In Review"
    BLOCKED = "blocked", "Blocked"
    DONE = "done", "Completed"
    CANCELLED = "cancelled", "Cancelled"


STATUS_ORDER = [s.value for s in Status]
CLOSED = (Status.DONE, Status.CANCELLED)


def default_workflow():
    """Every status on, any move allowed. Projects can switch columns off and restrict moves."""
    return {"statuses": list(STATUS_ORDER), "transitions": {}}


class Project(models.Model):
    class State(models.TextChoices):
        PLANNING = "planning", "Planning"
        ACTIVE = "active", "Active"
        ON_HOLD = "on_hold", "On hold"
        COMPLETED = "completed", "Completed"
        CANCELLED = "cancelled", "Cancelled"

    key = models.CharField(
        max_length=10, unique=True,
        validators=[RegexValidator(r"^[A-Z][A-Z0-9]{1,9}$", "2–10 capital letters or digits, starting with a letter.")],
        help_text="Short prefix for issue keys, e.g. WEB → WEB-12",
    )
    name = models.CharField(max_length=120)
    description = models.TextField(blank=True)
    color = models.CharField(max_length=7, default="#6366f1")
    lead = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="led_projects")
    members = models.ManyToManyField(settings.AUTH_USER_MODEL, blank=True, related_name="projects")
    status = models.CharField(max_length=12, choices=State.choices, default=State.ACTIVE)
    priority = models.PositiveSmallIntegerField(choices=Priority.choices, default=Priority.MEDIUM)
    start_date = models.DateField(null=True, blank=True)
    target_date = models.DateField(null=True, blank=True, help_text="Expected completion date")
    workflow = models.JSONField(default=default_workflow)
    is_archived = models.BooleanField(default=False)
    issue_seq = models.PositiveIntegerField(default=0, editable=False)
    created_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return f"{self.key} · {self.name}"

    @property
    def enabled_statuses(self) -> list[str]:
        enabled = set((self.workflow or {}).get("statuses") or STATUS_ORDER)
        return [s for s in STATUS_ORDER if s in enabled]

    def allowed_moves(self, from_status) -> list[str] | None:
        """Statuses an issue may move to from `from_status`; None means any enabled status."""
        rules = (self.workflow or {}).get("transitions") or {}
        return rules.get(from_status)

    @property
    def default_status(self) -> str:
        enabled = self.enabled_statuses
        return Status.TODO if Status.TODO in enabled else enabled[0]


class ProjectModule(models.Model):
    """A part of a project (Login, Payments, Admin panel…) that tasks and bugs belong to."""

    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name="modules")
    name = models.CharField(max_length=80)
    description = models.CharField(max_length=255, blank=True)
    lead = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]
        constraints = [models.UniqueConstraint(fields=["project", "name"], name="unique_module_name")]

    def __str__(self):
        return f"{self.project.key} · {self.name}"


class Issue(models.Model):
    class Type(models.TextChoices):
        TASK = "task", "Task"
        BUG = "bug", "Bug"
        STORY = "story", "Story"
        EPIC = "epic", "Epic"

    Status = Status
    Priority = Priority

    project = models.ForeignKey(Project, on_delete=models.CASCADE, related_name="issues")
    number = models.PositiveIntegerField(editable=False)
    title = models.CharField(max_length=255)
    description = models.TextField(blank=True)
    type = models.CharField(max_length=10, choices=Type.choices, default=Type.TASK)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.TODO)
    priority = models.PositiveSmallIntegerField(choices=Priority.choices, default=Priority.MEDIUM)
    module = models.ForeignKey(ProjectModule, null=True, blank=True, on_delete=models.SET_NULL, related_name="issues")
    parent = models.ForeignKey("self", null=True, blank=True, on_delete=models.CASCADE, related_name="subtasks")
    assignee = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="assigned_issues")
    collaborators = models.ManyToManyField(settings.AUTH_USER_MODEL, blank=True, related_name="collaborating_issues")
    reporter = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="reported_issues")
    blocked_by = models.ManyToManyField("self", symmetrical=False, blank=True, related_name="blocks")
    related = models.ManyToManyField("self", symmetrical=True, blank=True)
    start_date = models.DateField(null=True, blank=True)
    due_date = models.DateField(null=True, blank=True)
    estimate_hours = models.DecimalField(max_digits=6, decimal_places=2, null=True, blank=True)
    story_points = models.PositiveSmallIntegerField(null=True, blank=True)
    labels = models.CharField(max_length=255, blank=True, help_text="Comma-separated")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    resolved_at = models.DateTimeField(null=True, blank=True, help_text="When it was completed or cancelled")

    class Meta:
        ordering = ["-priority", "-updated_at"]
        constraints = [models.UniqueConstraint(fields=["project", "number"], name="unique_issue_number")]
        indexes = [models.Index(fields=["status"]), models.Index(fields=["assignee", "status"]), models.Index(fields=["due_date"])]

    @property
    def key(self) -> str:
        return f"{self.project.key}-{self.number}"

    @property
    def is_closed(self) -> bool:
        return self.status in CLOSED

    @property
    def is_overdue(self) -> bool:
        return bool(self.due_date and not self.is_closed and self.due_date < timezone.localdate())

    def save(self, *args, **kwargs):
        if not self.number:
            with transaction.atomic():
                Project.objects.filter(pk=self.project_id).update(issue_seq=F("issue_seq") + 1)
                self.number = Project.objects.values_list("issue_seq", flat=True).get(pk=self.project_id)
        if self.status in CLOSED and not self.resolved_at:
            self.resolved_at = timezone.now()
        elif self.status not in CLOSED:
            self.resolved_at = None
        super().save(*args, **kwargs)

    def __str__(self):
        return f"{self.key} {self.title}"


class ChecklistItem(models.Model):
    issue = models.ForeignKey(Issue, on_delete=models.CASCADE, related_name="checklist")
    text = models.CharField(max_length=255)
    is_done = models.BooleanField(default=False)
    position = models.PositiveIntegerField(default=0)
    done_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    done_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["position", "id"]


@deconstructible
class PrivateStorage(FileSystemStorage):
    """Files outside MEDIA_ROOT. Reads the setting each time so tests can point it at a temp folder."""

    @property
    def base_location(self):
        return self._value_or_setting(self._location, settings.PRIVATE_MEDIA_ROOT)

    @property
    def location(self):
        return os.path.abspath(self.base_location)

    @property
    def base_url(self):
        return None


private_storage = PrivateStorage()


def attachment_path(instance, filename):
    return f"issues/{instance.issue_id}/{timezone.now():%Y%m%d%H%M%S}_{os.path.basename(filename)[-120:]}"


class Attachment(models.Model):
    """A file on an issue or bug: screenshots, recordings, logs. Stored privately."""

    class Kind(models.TextChoices):
        IMAGE = "image", "Image"
        VIDEO = "video", "Video"
        LOG = "log", "Log / text"
        FILE = "file", "File"

    issue = models.ForeignKey(Issue, on_delete=models.CASCADE, related_name="attachments")
    file = models.FileField(upload_to=attachment_path, storage=private_storage, max_length=255)
    name = models.CharField(max_length=255)
    size = models.PositiveBigIntegerField(default=0)
    content_type = models.CharField(max_length=100)
    kind = models.CharField(max_length=10, choices=Kind.choices, default=Kind.FILE)
    caption = models.TextField(blank=True, help_text="What this evidence shows")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["created_at", "id"]


class Comment(models.Model):
    issue = models.ForeignKey(Issue, on_delete=models.CASCADE, related_name="comments")
    author = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    body = models.TextField()
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]


class Activity(models.Model):
    """Audit trail per issue; also feeds the dashboard 'recent activity' stream."""

    issue = models.ForeignKey(Issue, on_delete=models.CASCADE, related_name="activity")
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    action = models.CharField(max_length=30)  # created, status, assignee, priority, commented, attachment, checklist…
    detail = models.CharField(max_length=255, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-created_at", "-id"]


# ---------------------------------------------------------------- QA bugs


class Bug(models.Model):
    """
    QA record for an issue of type Bug. The issue keeps the shared parts (title, project, module,
    assignee = developer, priority, due date, comments, attachments, history); this keeps the QA
    fields and the bug lifecycle. The issue's task status is derived from the bug status, so bugs
    still show correctly on boards, workload and overdue lists.
    """

    class State(models.TextChoices):
        OPEN = "open", "Open"
        ASSIGNED = "assigned", "Assigned"
        IN_PROGRESS = "in_progress", "In Progress"
        FIXED = "fixed", "Fixed – Ready for QA"
        UNDER_QA = "under_qa", "Under QA Testing"
        VERIFIED = "verified", "Verified – Closed"
        REOPENED = "reopened", "Reopened"
        REJECTED = "rejected", "Rejected"
        DUPLICATE = "duplicate", "Duplicate"
        CANNOT_REPRODUCE = "cannot_reproduce", "Cannot Reproduce"

    class Severity(models.TextChoices):
        CRITICAL = "critical", "Critical"
        MAJOR = "major", "Major"
        MINOR = "minor", "Minor"
        TRIVIAL = "trivial", "Trivial"

    class Environment(models.TextChoices):
        DEVELOPMENT = "development", "Development"
        STAGING = "staging", "Staging"
        PRODUCTION = "production", "Production"

    class Platform(models.TextChoices):
        WEB = "web", "Web"
        ANDROID = "android", "Android"
        IOS = "ios", "iOS"

    issue = models.OneToOneField(Issue, on_delete=models.CASCADE, primary_key=True, related_name="bug")
    number = models.PositiveIntegerField(unique=True, editable=False)
    status = models.CharField(max_length=20, choices=State.choices, default=State.OPEN)
    severity = models.CharField(max_length=10, choices=Severity.choices, default=Severity.MAJOR)
    environment = models.CharField(max_length=12, choices=Environment.choices, default=Environment.STAGING)
    platform = models.CharField(max_length=10, choices=Platform.choices, default=Platform.WEB)
    browser = models.CharField(max_length=60, blank=True)
    browser_version = models.CharField(max_length=30, blank=True)
    device = models.CharField(max_length=80, blank=True)
    os = models.CharField(max_length=60, blank=True, help_text="Operating system and version")
    steps_to_reproduce = models.TextField(blank=True)
    expected_result = models.TextField(blank=True)
    actual_result = models.TextField(blank=True)
    qa_owner = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="qa_bugs")
    reported_on = models.DateField(default=timezone.localdate)
    fix_details = models.TextField(blank=True)
    duplicate_of = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="duplicates")
    reopen_count = models.PositiveSmallIntegerField(default=0)
    fixed_at = models.DateTimeField(null=True, blank=True)
    closed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ["-number"]
        indexes = [models.Index(fields=["status"]), models.Index(fields=["severity"])]

    @property
    def code(self) -> str:
        return f"BUG-{self.number:03d}"

    def save(self, *args, **kwargs):
        if not self.number:
            with transaction.atomic():
                self.number = (Bug.objects.select_for_update().aggregate(n=Max("number"))["n"] or 0) + 1
                super().save(*args, **kwargs)
            return
        super().save(*args, **kwargs)

    def __str__(self):
        return self.code
