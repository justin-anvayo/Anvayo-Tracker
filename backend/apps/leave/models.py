import os
from datetime import timedelta
from decimal import Decimal

from django.conf import settings
from django.db import models
from django.utils import timezone

from apps.projects.models import private_storage


class LeaveType(models.Model):
    name = models.CharField(max_length=60, unique=True)
    code = models.CharField(max_length=10, unique=True)
    color = models.CharField(max_length=7, default="#6366f1")
    annual_quota = models.DecimalField(max_digits=5, decimal_places=1, default=0,
                                       help_text="Days per calendar year. 0 = no limit (e.g. unpaid leave).")
    is_paid = models.BooleanField(default=True)
    is_active = models.BooleanField(default=True)
    order = models.PositiveSmallIntegerField(default=0)
    # ---- policy
    carry_forward_max = models.DecimalField(
        max_digits=5, decimal_places=1, default=0,
        help_text="Unused days that roll over into next year, at most this many. 0 = nothing carries forward.")
    allow_half_day = models.BooleanField(default=True)
    counts_non_working_days = models.BooleanField(
        default=False, help_text="Count weekends and holidays inside the leave too (e.g. maternity leave).")
    reason_required = models.BooleanField(default=False)
    document_required_over = models.DecimalField(
        max_digits=4, decimal_places=1, null=True, blank=True,
        help_text="Ask for a supporting document when the leave is longer than this many days. "
                  "0 = always; empty = never.")
    min_notice_days = models.PositiveSmallIntegerField(
        default=0, help_text="Requests with less notice need HR approval.")
    max_consecutive_days = models.DecimalField(
        max_digits=5, decimal_places=1, default=0, help_text="Longer requests need HR approval. 0 = no limit.")

    class Meta:
        ordering = ["order", "name"]

    def __str__(self):
        return self.name

    def needs_document(self, days) -> bool:
        return self.document_required_over is not None and Decimal(days) > self.document_required_over

    @property
    def unlimited(self) -> bool:
        return self.annual_quota == 0


class LeavePolicy(models.Model):
    """Company-wide leave rules. There is one row (pk=1); use LeavePolicy.current()."""

    weekend_days = models.JSONField(default=list, help_text="Weekdays that are not working days: 0=Mon … 6=Sun.")
    half_day_enabled = models.BooleanField(default=True)
    backdate_days = models.PositiveSmallIntegerField(
        default=7, help_text="Leave starting more than this many days ago needs HR approval.")
    escalate_after_days = models.PositiveSmallIntegerField(
        default=3, help_text="Pending this many days with the manager: HR and Super Admins can pick it up.")
    updated_at = models.DateTimeField(auto_now=True)
    updated_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")

    @classmethod
    def current(cls) -> "LeavePolicy":
        obj = cls.objects.filter(pk=1).first()
        return obj or cls(pk=1, weekend_days=[5, 6])

    @property
    def weekends(self) -> set[int]:
        return set(self.weekend_days if self.weekend_days is not None else [5, 6])


class Holiday(models.Model):
    date = models.DateField(unique=True)
    name = models.CharField(max_length=100)

    class Meta:
        ordering = ["date"]

    def __str__(self):
        return f"{self.date} {self.name}"


def non_working(start, end, policy=None) -> set:
    """Weekend days (by policy) and company holidays between start and end."""
    policy = policy or LeavePolicy.current()
    out = set(Holiday.objects.filter(date__range=(start, end)).values_list("date", flat=True))
    d = start
    while d <= end:
        if d.weekday() in policy.weekends:
            out.add(d)
        d += timedelta(days=1)
    return out


def working_days(start, end, half_day=False, leave_type=None, policy=None) -> Decimal:
    """Days of leave between start and end (inclusive): working days only, unless the type counts calendar days."""
    if leave_type is not None and leave_type.counts_non_working_days:
        days = (end - start).days + 1
    else:
        off = non_working(start, end, policy)
        days, d = 0, start
        while d <= end:
            if d not in off:
                days += 1
            d += timedelta(days=1)
    if half_day and days:
        return Decimal("0.5")
    return Decimal(days)


class LeaveRequest(models.Model):
    class Status(models.TextChoices):
        PENDING = "pending", "Pending"
        APPROVED = "approved", "Approved"
        REJECTED = "rejected", "Rejected"
        CANCELLED = "cancelled", "Cancelled"

    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="leave_requests")
    leave_type = models.ForeignKey(LeaveType, on_delete=models.PROTECT, related_name="requests")
    start_date = models.DateField()
    end_date = models.DateField()
    class Half(models.TextChoices):
        FIRST = "first", "First half"
        SECOND = "second", "Second half"

    half_day = models.BooleanField(default=False)
    half_day_part = models.CharField(max_length=6, choices=Half.choices, blank=True)
    days = models.DecimalField(max_digits=5, decimal_places=1, editable=False)
    reason = models.TextField(blank=True)
    status = models.CharField(max_length=10, choices=Status.choices, default=Status.PENDING)
    approver = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    decided_at = models.DateTimeField(null=True, blank=True)
    decision_note = models.CharField(max_length=255, blank=True)
    # Policy rules this request breaks ([{code, message}]). Only HR or a Super Admin can approve it.
    exceptions = models.JSONField(default=list, blank=True)
    # Decided by HR / a Super Admin instead of the person it was routed to (an exceptional approval).
    override = models.BooleanField(default=False)
    cancelled_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    cancelled_at = models.DateTimeField(null=True, blank=True)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-start_date", "-id"]
        indexes = [models.Index(fields=["user", "status"]), models.Index(fields=["start_date", "end_date"])]

    def __str__(self):
        return f"{self.user} {self.leave_type} {self.start_date}–{self.end_date}"

    @property
    def needs_exception(self) -> bool:
        return bool(self.exceptions)


def leave_document_path(instance, filename):
    return f"leave/{instance.request_id}/{timezone.now():%Y%m%d%H%M%S}_{os.path.basename(filename)[-120:]}"


class LeaveDocument(models.Model):
    """Supporting document (medical certificate, invitation…). Private: owner, their approvers, HR."""

    request = models.ForeignKey(LeaveRequest, on_delete=models.CASCADE, related_name="documents")
    file = models.FileField(upload_to=leave_document_path, storage=private_storage, max_length=255)
    name = models.CharField(max_length=255)
    size = models.PositiveIntegerField(default=0)
    content_type = models.CharField(max_length=100, default="application/octet-stream")
    uploaded_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["created_at"]
