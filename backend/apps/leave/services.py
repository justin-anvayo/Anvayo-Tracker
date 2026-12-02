"""
Leave rules in one place: balances (with carry-forward), overlap checks, policy evaluation and routing.

A request is checked against two kinds of rules:
  - hard rules block it (overlap, wrong dates, half day not allowed, missing reason or document);
  - policy exceptions let it be submitted, but only HR or a Super Admin can approve it
    (more days than the balance, too little notice, too far in the past, longer than allowed).
"""
from dataclasses import dataclass, field
from datetime import date, timedelta
from decimal import Decimal

from django.db.models import Q, Sum
from django.db.models.functions import ExtractYear
from django.utils import timezone

from apps.accounts.models import Role, User
from apps.accounts.rbac import P, has

from .models import LeavePolicy, LeaveRequest, LeaveType, working_days

ACTIVE = ("pending", "approved")
HISTORY_YEARS = 10  # carry-forward looks back at most this far


def _used_by_year(user, types):
    rows = (LeaveRequest.objects.filter(user=user, leave_type__in=types, status__in=ACTIVE)
            .annotate(y=ExtractYear("start_date")).values("leave_type_id", "y", "status").annotate(total=Sum("days")))
    used = {}
    for r in rows:
        key = (r["leave_type_id"], r["y"])
        bucket = used.setdefault(key, {"approved": Decimal(0), "pending": Decimal(0)})
        bucket[r["status"]] += r["total"] or Decimal(0)
    return used


def _first_year(user, year):
    emp = getattr(user, "employee", None)
    joined = emp.join_date.year if emp and emp.join_date else year
    return max(min(joined, year), year - HISTORY_YEARS)


def carried_in(t: LeaveType, year: int, used: dict, first_year: int) -> Decimal:
    """Days carried into `year`: each year's unused entitlement rolls over, capped at carry_forward_max."""
    if t.unlimited or not t.carry_forward_max:
        return Decimal(0)
    carry = Decimal(0)
    for y in range(first_year, year):
        u = used.get((t.id, y), {})
        left = t.annual_quota + carry - u.get("approved", 0) - u.get("pending", 0)
        carry = min(t.carry_forward_max, max(Decimal(0), left))
    return carry


def balances(user, year):
    """Per leave type: quota, carried forward, used (approved), pending and remaining days for a calendar year."""
    types = list(LeaveType.objects.filter(is_active=True))
    used = _used_by_year(user, types)
    first = _first_year(user, year)
    out = []
    for t in types:
        u = used.get((t.id, year), {})
        a, p = u.get("approved", Decimal(0)), u.get("pending", Decimal(0))
        carry = carried_in(t, year, used, first)
        out.append({
            "leave_type": t.id, "name": t.name, "code": t.code, "color": t.color, "is_paid": t.is_paid,
            "quota": None if t.unlimited else float(t.annual_quota),
            "carried_forward": float(carry),
            "entitled": None if t.unlimited else float(t.annual_quota + carry),
            "used": float(a), "pending": float(p),
            "remaining": None if t.unlimited else float(t.annual_quota + carry - a - p),
            "allow_half_day": t.allow_half_day, "reason_required": t.reason_required,
            "document_required_over": None if t.document_required_over is None else float(t.document_required_over),
            "min_notice_days": t.min_notice_days, "counts_non_working_days": t.counts_non_working_days,
        })
    return out


def overlapping(user, start, end, exclude_id=None, half_part=""):
    """Active requests clashing with these dates. Morning and afternoon halves of one day don't clash."""
    qs = LeaveRequest.objects.filter(user=user, status__in=ACTIVE).filter(Q(start_date__lte=end) & Q(end_date__gte=start))
    if exclude_id:
        qs = qs.exclude(pk=exclude_id)
    if not half_part or start != end:
        return qs
    clash = [r.pk for r in qs if not (r.half_day and r.start_date == r.end_date and r.half_day_part and r.half_day_part != half_part)]
    return qs.filter(pk__in=clash)


@dataclass
class Evaluation:
    days: Decimal = Decimal(0)
    errors: dict = field(default_factory=dict)       # hard rules: field -> message
    exceptions: list = field(default_factory=list)   # [{code, message}] needs HR / Super Admin approval
    document_required: bool = False

    def as_dict(self):
        return {"days": float(self.days), "errors": self.errors, "exceptions": self.exceptions,
                "document_required": self.document_required, "routed_to": None}


def evaluate(user, leave_type: LeaveType, start: date, end: date, half_day=False, half_part="", reason="",
             documents=0, exclude_id=None, today=None) -> Evaluation:
    today = today or timezone.localdate()
    policy = LeavePolicy.current()
    ev = Evaluation()
    if not leave_type.is_active:
        ev.errors["leave_type"] = "This leave type is no longer available."
    if end < start:
        ev.errors["end_date"] = "End date must be on or after the start date."
        return ev
    if start.year != end.year:
        ev.errors["end_date"] = "Split leave that crosses into a new year into two requests."
    if half_day:
        if start != end:
            ev.errors["half_day"] = "Half day is only for single-day leave."
        elif not policy.half_day_enabled:
            ev.errors["half_day"] = "Half-day leave isn't allowed."
        elif not leave_type.allow_half_day:
            ev.errors["half_day"] = f"{leave_type.name} can't be taken as a half day."
        elif half_part not in ("first", "second"):
            ev.errors["half_day_part"] = "Choose the first or second half of the day."
    ev.days = working_days(start, end, half_day and start == end, leave_type, policy)
    if not ev.days:
        ev.errors["start_date"] = "Those dates are all weekends or holidays."
    if overlapping(user, start, end, exclude_id, half_part if half_day else "").exists():
        ev.errors["start_date"] = "You already have leave booked on some of these dates."
    if leave_type.reason_required and not (reason or "").strip():
        ev.errors["reason"] = f"Give a reason for {leave_type.name.lower()}."
    ev.document_required = leave_type.needs_document(ev.days)
    if ev.document_required and documents < 1:
        ev.errors["documents"] = (f"Attach a supporting document for {leave_type.name.lower()}"
                                  + (f" longer than {leave_type.document_required_over:g} day(s)." if leave_type.document_required_over else "."))

    # ---- policy exceptions
    if not leave_type.unlimited and ev.days:
        bal = next((b for b in balances(user, start.year) if b["leave_type"] == leave_type.id), None)
        left = Decimal(str(bal["remaining"])) if bal else Decimal(0)
        if exclude_id:  # editing: don't count this request against itself
            left += LeaveRequest.objects.filter(pk=exclude_id).values_list("days", flat=True).first() or 0
        if ev.days > left:
            ev.exceptions.append({"code": "balance", "message": f"Needs {ev.days:g} day(s) but only {left:g} of {leave_type.name} left for {start.year}."})
    if leave_type.min_notice_days and today <= start < today + timedelta(days=leave_type.min_notice_days):
        ev.exceptions.append({"code": "notice", "message": f"{leave_type.name} needs {leave_type.min_notice_days} day(s) notice."})
    if start < today - timedelta(days=policy.backdate_days):
        ev.exceptions.append({"code": "backdated", "message": f"Starts more than {policy.backdate_days} day(s) ago."})
    if leave_type.max_consecutive_days and ev.days > leave_type.max_consecutive_days:
        ev.exceptions.append({"code": "too_long", "message": f"Longer than the {leave_type.max_consecutive_days:g} days allowed in one go."})
    return ev


# ---------------------------------------------------------------- routing

def leave_admins(exclude=None):
    """HR and Super Admins: the fallback approvers and the only ones who approve policy exceptions."""
    qs = User.objects.filter(is_active=True, role__in=[Role.SUPER_ADMIN, Role.HR])
    return qs.exclude(pk=exclude.pk) if exclude else qs


def manager_of(user):
    emp = getattr(user, "employee", None)
    mgr = emp.manager.user if emp and emp.manager_id else None
    return mgr if mgr and mgr.is_active else None


def is_away(user, day=None) -> bool:
    day = day or timezone.localdate()
    return LeaveRequest.objects.filter(user=user, status="approved", start_date__lte=day, end_date__gte=day).exists()


def routed_to(req: LeaveRequest) -> list:
    """Who should act on a pending request, in order: the manager, plus HR / Super Admins when
    there's no manager, the manager is away, the request needs an exception, or it has waited too long."""
    owner, mgr = req.user, manager_of(req.user)
    people = [mgr] if mgr and mgr.pk != owner.pk else []
    policy = LeavePolicy.current()
    waited = req.created_at and (timezone.now() - req.created_at).days >= policy.escalate_after_days
    if not people or req.exceptions or (mgr and is_away(mgr)) or waited:
        people += [u for u in leave_admins(exclude=owner) if u not in people]
    if not people and has(owner, P.APPROVE_ALL_LEAVE):
        people = [owner]  # the only admin left approves their own (recorded)
    return people


def is_exceptional(approver, req: LeaveRequest) -> bool:
    """HR / Super Admin deciding a request that belongs with an available manager, or one that breaks policy."""
    mgr = manager_of(req.user)
    return bool(req.exceptions) or bool(mgr and mgr.pk != approver.pk and not is_away(mgr))
