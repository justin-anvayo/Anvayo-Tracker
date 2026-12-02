"""
Employee lifecycle: history, resignation, offboarding.

Every change to someone's job goes through here so it lands in EmployeeHistory, whichever screen
or API call made it. Records are never deleted; leaving the company disables the login and keeps
everything else.
"""
from datetime import date

from django.db import transaction
from django.utils import timezone

from apps.notifications.services import notify, people_admins

from .models import Employee, EmployeeHistory

Kind = EmployeeHistory.Kind
UNSET = object()  # "not given", as opposed to None meaning "no manager"

# What we watch on a record, and how each value reads in the history.
TRACKED = {
    Kind.DESIGNATION: lambda e: e.designation,
    Kind.DEPARTMENT: lambda e: e.department.name,
    Kind.MANAGER: lambda e: e.manager.user.full_name if e.manager_id else "No manager",
    Kind.ROLE: lambda e: e.user.get_role_display(),
    Kind.STATUS: lambda e: e.get_status_display(),
    Kind.EMPLOYMENT_TYPE: lambda e: e.get_employment_type_display(),
    Kind.JOIN_DATE: lambda e: e.join_date.isoformat(),
}


def snapshot(employee: Employee) -> dict:
    return {kind: read(employee) for kind, read in TRACKED.items()}


def record(employee, kind, actor=None, effective_date=None, old="", new="", note=""):
    return EmployeeHistory.objects.create(
        employee=employee, kind=kind, old_value=str(old)[:255], new_value=str(new)[:255],
        effective_date=effective_date or timezone.localdate(), note=note[:255], changed_by=actor,
    )


def record_changes(employee, before: dict, actor, effective_date=None, note="") -> list[str]:
    """Write one history row per tracked field that changed. Returns the kinds that changed."""
    after = snapshot(employee)
    changed = [k for k in TRACKED if before[k] != after[k]]
    for kind in changed:
        record(employee, kind, actor, effective_date, before[kind], after[kind], note)
    return changed


def record_joined(employee, actor):
    record(employee, Kind.JOINED, actor, employee.join_date,
           new=f"{employee.designation} · {employee.department.name}", note=employee.get_employment_type_display())


@transaction.atomic
def resign(employee: Employee, actor, resignation_date: date, exit_date: date, reason: str = ""):
    """Record a resignation: the person works their notice and keeps their login until offboarded."""
    employee.status = Employee.Status.NOTICE
    employee.resignation_date = resignation_date
    employee.exit_date = exit_date
    employee.exit_reason = reason
    employee.save(update_fields=["status", "resignation_date", "exit_date", "exit_reason", "updated_at"])
    record(employee, Kind.RESIGNATION, actor, resignation_date, new=f"Last working day {exit_date:%d %b %Y}", note=reason)
    if employee.manager_id:
        notify(employee.manager.user, "team_member_leaving", f"{employee.user.full_name} has resigned",
               message=f"Last working day {exit_date:%d %b %Y}.", link=f"/employees/{employee.id}", actor=actor)
    for admin in people_admins().exclude(pk__in=[employee.user_id, employee.manager.user_id if employee.manager_id else 0]):
        notify(admin, "employee_resigned", f"{employee.user.full_name} has resigned",
               message=f"{employee.designation}, {employee.department.name} · last working day {exit_date:%d %b %Y}.",
               link=f"/employees/{employee.id}", actor=actor)


@transaction.atomic
def withdraw_resignation(employee: Employee, actor):
    old_exit = employee.exit_date
    employee.status = Employee.Status.ACTIVE
    employee.resignation_date = employee.exit_date = None
    employee.exit_reason = ""
    employee.save(update_fields=["status", "resignation_date", "exit_date", "exit_reason", "updated_at"])
    record(employee, Kind.RESIGNATION_WITHDRAWN, actor,
           old=f"Last working day {old_exit:%d %b %Y}" if old_exit else "", new="Staying")


def offboarding_impact(employee: Employee) -> dict:
    """What leaving would affect, so HR can hand things over first."""
    from apps.leave.models import LeaveRequest
    from apps.projects.models import CLOSED, Issue, Project

    reports = employee.reports.exclude(status=Employee.Status.RESIGNED).select_related("user")
    return {
        "open_issues": Issue.objects.filter(assignee=employee.user).exclude(status__in=CLOSED).count(),
        "direct_reports": [{"id": r.id, "name": r.user.full_name} for r in reports],
        "led_projects": [{"id": p.id, "key": p.key, "name": p.name}
                         for p in Project.objects.filter(lead=employee.user, is_archived=False)],
        "pending_leave": LeaveRequest.objects.filter(user=employee.user, status="pending").count(),
        "suggested_manager": employee.manager_id,
    }


@transaction.atomic
def offboard(employee: Employee, actor, exit_date: date | None = None, new_manager=UNSET,
             unassign_issues: bool = True, reason: str = "") -> dict:
    """
    End someone's employment: login off, status Left, history kept.
    Their direct reports move to `new_manager` (default: the leaver's own manager), their open
    issues go back to unassigned, and their pending leave requests are cancelled.
    """
    from apps.leave.models import LeaveRequest
    from apps.projects.models import CLOSED, Activity, Issue

    exit_date = exit_date or employee.exit_date or timezone.localdate()
    before = snapshot(employee)
    employee.status = Employee.Status.RESIGNED
    employee.exit_date = exit_date
    if reason:
        employee.exit_reason = reason
    employee.save(update_fields=["status", "exit_date", "exit_reason", "updated_at"])
    employee.user.is_active = False
    employee.user.save(update_fields=["is_active"])
    # Their browsers stop being push targets (nothing is sent to inactive people anyway; this removes the devices).
    from apps.notifications.models import PushSubscription

    PushSubscription.objects.filter(user=employee.user).delete()
    record_changes(employee, before, actor, exit_date)
    record(employee, Kind.EXIT, actor, exit_date, new="Left", note=employee.exit_reason)

    successor = employee.manager if new_manager is UNSET else new_manager
    moved = 0
    for report in employee.reports.exclude(status=Employee.Status.RESIGNED).select_related("user", "manager__user"):
        report_before = snapshot(report)
        report.manager = successor
        report.save(update_fields=["manager", "updated_at"])
        record_changes(report, report_before, actor, exit_date, note=f"{employee.user.full_name} left")
        moved += 1
        if successor:
            notify(report.user, "manager_changed", f"Your manager is now {successor.user.full_name}",
                   link="/profile", actor=actor)
            notify(successor.user, "team_member_joined", f"{report.user.full_name} now reports to you",
                   link=f"/employees/{report.id}", actor=actor)

    unassigned = 0
    if unassign_issues:
        for issue in Issue.objects.filter(assignee=employee.user).exclude(status__in=CLOSED):
            issue.assignee = None
            issue.save(update_fields=["assignee", "updated_at"])
            Activity.objects.create(issue=issue, actor=actor, action="assignee",
                                    detail=f"Unassigned ({employee.user.full_name} left)")
            unassigned += 1

    cancelled = LeaveRequest.objects.filter(user=employee.user, status="pending").update(status="cancelled")
    return {"reports_moved": moved, "issues_unassigned": unassigned, "leave_cancelled": cancelled}
