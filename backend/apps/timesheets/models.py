from datetime import timedelta

from django.conf import settings
from django.db import models


def week_start(d):
    """Monday of the week containing d."""
    return d - timedelta(days=d.weekday())


class TimeEntry(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="time_entries")
    issue = models.ForeignKey("projects.Issue", null=True, blank=True, on_delete=models.SET_NULL, related_name="time_entries")
    project = models.ForeignKey("projects.Project", null=True, blank=True, on_delete=models.SET_NULL, related_name="time_entries")
    date = models.DateField()
    minutes = models.PositiveIntegerField()
    description = models.CharField(max_length=255, blank=True)
    billable = models.BooleanField(default=True)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["-date", "-created_at"]
        indexes = [models.Index(fields=["user", "date"])]

    def save(self, *args, **kwargs):
        if self.issue_id and not self.project_id:
            self.project_id = self.issue.project_id
        super().save(*args, **kwargs)


class Timesheet(models.Model):
    """A user's week. Submitting sends it to their manager; submitted/approved weeks are locked."""

    class Status(models.TextChoices):
        DRAFT = "draft", "Draft"
        SUBMITTED = "submitted", "Submitted"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Rejected"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="timesheets")
    week_start = models.DateField()
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.DRAFT)
    submitted_at = models.DateTimeField(null=True, blank=True)
    reviewer = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    reviewed_at = models.DateTimeField(null=True, blank=True)
    note = models.CharField(max_length=255, blank=True)

    class Meta:
        ordering = ["-week_start"]
        constraints = [models.UniqueConstraint(fields=["user", "week_start"], name="one_timesheet_per_week")]

    @property
    def locked(self) -> bool:
        return self.status in (self.Status.SUBMITTED, self.Status.APPROVED)


def is_locked(user, d) -> bool:
    return Timesheet.objects.filter(user=user, week_start=week_start(d), status__in=["submitted", "approved"]).exists()


class TimesheetEvent(models.Model):
    """
    The timesheet's history, append-only: who submitted, approved, returned, commented, reopened or
    corrected it, when and why. Administrator corrections keep the entry before and after.
    """

    class Action(models.TextChoices):
        SUBMITTED = "submitted", "Submitted"
        WITHDRAWN = "withdrawn", "Withdrawn"
        APPROVED = "approved", "Approved"
        RETURNED = "returned", "Returned for correction"
        COMMENT = "comment", "Comment"
        REOPENED = "reopened", "Reopened by an administrator"
        CORRECTED = "corrected", "Corrected by an administrator"

    timesheet = models.ForeignKey(Timesheet, on_delete=models.CASCADE, related_name="events")
    actor = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    action = models.CharField(max_length=12, choices=Action.choices)
    text = models.TextField(blank=True, help_text="Comment, decision note or reason")
    changes = models.JSONField(default=list, blank=True, help_text="Corrections: [{op, before, after}]")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at", "id"]

    def save(self, *args, **kwargs):
        if self.pk:
            raise ValueError("Timesheet history can't be edited.")
        super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise ValueError("Timesheet history can't be deleted.")
