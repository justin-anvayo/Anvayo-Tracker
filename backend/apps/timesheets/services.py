"""Timesheet history, days off inside a week, and the reminder jobs."""
from datetime import timedelta

from django.utils import timezone

from apps.accounts.models import User
from apps.accounts.rbac import P, has
from apps.notifications.services import notify

from .models import Timesheet, TimesheetEvent, TimeEntry, week_start


def log(sheet, actor, action, text="", changes=None):
    return TimesheetEvent.objects.create(timesheet=sheet, actor=actor, action=action, text=text or "", changes=changes or [])


def entry_snapshot(e: TimeEntry) -> dict:
    return {
        "id": e.pk, "date": e.date.isoformat(), "minutes": e.minutes, "billable": e.billable,
        "description": e.description, "issue": e.issue_id, "issue_key": e.issue.key if e.issue_id else None,
        "project": e.project_id,
    }


def days_off(user, start, end) -> dict:
    """{date: {"label", "fraction"}} for weekends (company policy), holidays and approved leave."""
    from apps.leave.models import Holiday, LeavePolicy, LeaveRequest

    policy = LeavePolicy.current()
    out = {}
    d = start
    while d <= end:
        if d.weekday() in policy.weekends:
            out[d] = {"label": "Weekend", "fraction": 1}
        d += timedelta(days=1)
    for h in Holiday.objects.filter(date__range=(start, end)):
        out[h.date] = {"label": h.name, "fraction": 1}
    for r in LeaveRequest.objects.filter(user=user, status="approved", start_date__lte=end, end_date__gte=start).select_related("leave_type"):
        d = max(r.start_date, start)
        while d <= min(r.end_date, end):
            if d not in out or out[d]["label"] == "Weekend" and r.leave_type.counts_non_working_days:
                out[d] = {"label": r.leave_type.name + (" (half day)" if r.half_day else ""), "fraction": 0.5 if r.half_day else 1}
            d += timedelta(days=1)
    return out


def working_days_in_week(user, start) -> float:
    off = days_off(user, start, start + timedelta(days=6))
    return sum(1 - off.get(start + timedelta(days=i), {"fraction": 0})["fraction"] for i in range(7))


def _loggers():
    from apps.accounts.rbac import ROLE_PERMISSIONS

    roles = [r for r, perms in ROLE_PERMISSIONS.items() if P.LOG_TIME in perms]
    return User.objects.filter(is_active=True, role__in=roles).select_related("employee__manager__user")


def remind_missing(today=None) -> int:
    """
    Monday job: people whose last week isn't submitted (and had working days, not all on leave) get a
    reminder; managers get one summary of their team. Returns how many people were reminded.
    """
    today = today or timezone.localdate()
    start = week_start(today) - timedelta(days=7)
    end = start + timedelta(days=6)
    done = set(Timesheet.objects.filter(week_start=start, status__in=["submitted", "approved"]).values_list("user_id", flat=True))
    missing_by_manager: dict = {}
    reminded = 0
    for user in _loggers():
        emp = getattr(user, "employee", None)
        if user.pk in done or (emp and emp.join_date and emp.join_date > end):
            continue
        if working_days_in_week(user, start) <= 0:
            continue
        returned = Timesheet.objects.filter(user=user, week_start=start, status="rejected").exists()
        notify(user, "timesheet_missing",
               f"Your timesheet for the week of {start:%d %b} {'was returned and is still not resubmitted' if returned else 'is not submitted'}",
               message="Log your hours and submit the week so your manager can approve it.",
               link=f"/time?week={start.isoformat()}")
        reminded += 1
        mgr = emp.manager.user if emp and emp.manager_id else None
        if mgr and mgr.is_active:
            missing_by_manager.setdefault(mgr, []).append(user.full_name)
    for mgr, names in missing_by_manager.items():
        shown = ", ".join(names[:5]) + (f" and {len(names) - 5} more" if len(names) > 5 else "")
        notify(mgr, "timesheet_missing_team", f"{len(names)} timesheet{'s' if len(names) > 1 else ''} missing for the week of {start:%d %b}",
               message=shown, link="/time?tab=team")
    return reminded


def remind_pending_approvals(now=None) -> int:
    """Daily job: approvers with leave or timesheets waiting more than a day get one reminder each."""
    from apps.employees.access import can_approve_time
    from apps.leave.models import LeaveRequest
    from apps.leave.services import routed_to

    now = now or timezone.now()
    cutoff = now - timedelta(days=1)
    leave: dict = {}
    for req in LeaveRequest.objects.filter(status="pending", created_at__lte=cutoff).select_related("user__employee__manager__user"):
        for person in routed_to(req):
            if person.pk != req.user_id:
                leave.setdefault(person, []).append(req)
    sheets: dict = {}
    for sheet in Timesheet.objects.filter(status="submitted", submitted_at__lte=cutoff).select_related("user__employee__manager__user"):
        emp = getattr(sheet.user, "employee", None)
        mgr = emp.manager.user if emp and emp.manager_id and emp.manager.user.is_active else None
        approvers = [mgr] if mgr else [u for u in User.objects.filter(is_active=True) if has(u, P.APPROVE_ALL_TIME)]
        for person in approvers:
            if person.pk != sheet.user_id and can_approve_time(person, sheet.user):
                sheets.setdefault(person, []).append(sheet)
    sent = 0
    for person, reqs in leave.items():
        oldest = min(r.created_at for r in reqs)
        notify(person, "leave_pending_reminder", f"{len(reqs)} leave request{'s' if len(reqs) > 1 else ''} waiting for your approval",
               message=f"Oldest from {reqs[0].user.full_name if len(reqs) == 1 else 'the team'}, waiting {(now - oldest).days} day(s).",
               link="/leave?tab=approvals")
        sent += 1
    for person, items in sheets.items():
        notify(person, "timesheet_pending_reminder", f"{len(items)} timesheet{'s' if len(items) > 1 else ''} waiting for your approval",
               message=", ".join(sorted({s.user.full_name for s in items}))[:200], link="/time?tab=approvals")
        sent += 1
    return sent

