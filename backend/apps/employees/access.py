"""
Who can see and approve whose leave and time.

The reporting line (Employee.manager) drives approvals: your line manager approves
your leave and timesheets. HR and super admins can also approve leave. Nobody
approves their own requests, except a super admin (who has no one above them).
"""
from apps.accounts.models import Role
from apps.accounts.rbac import P, has, is_admin  # noqa: F401  (is_admin re-exported for callers)

from .models import Employee


def line_manager(user):
    emp = getattr(user, "employee", None)
    return emp.manager.user if emp and emp.manager_id else None


def report_user_ids(user) -> list[int]:
    """Users who report directly to `user`."""
    return list(Employee.objects.filter(manager__user=user).values_list("user_id", flat=True))


def sees_all_leave(user) -> bool:
    return has(user, P.APPROVE_ALL_LEAVE)


def sees_all_time(user) -> bool:
    return has(user, P.VIEW_ALL_TIME)


def can_approve_leave(approver, owner) -> bool:
    if approver.pk == owner.pk:
        return is_admin(approver)
    return sees_all_leave(approver) or owner.pk in report_user_ids(approver)


def can_approve_time(approver, owner) -> bool:
    if approver.pk == owner.pk:
        return is_admin(approver)
    return has(approver, P.APPROVE_ALL_TIME) or owner.pk in report_user_ids(approver)


def can_view_time_of(viewer, owner) -> bool:
    return viewer.pk == owner.pk or sees_all_time(viewer) or owner.pk in report_user_ids(viewer)


def approvers_for(owner, kind: str):
    """People to notify when `owner` asks for approval. kind: 'leave' | 'time'."""
    from apps.accounts.models import User

    mgr = line_manager(owner)
    if mgr and mgr.is_active:
        return [mgr]
    roles = [Role.SUPER_ADMIN, Role.HR] if kind == "leave" else [Role.SUPER_ADMIN]
    return list(User.objects.filter(is_active=True, role__in=roles).exclude(pk=owner.pk))


# --- Who sees what on an employee record --------------------------------------------------------

def manages_directly(viewer, employee) -> bool:
    return bool(employee.manager_id and employee.manager.user_id == viewer.pk)


def sees_former_employees(viewer) -> bool:
    """People who have left are visible to HR and admins only."""
    return has(viewer, P.MANAGE_EMPLOYEES)


def sees_contact(viewer, employee) -> bool:
    """Mobile number: HR, admins, the person and their direct manager."""
    return has(viewer, P.VIEW_PERSONAL_DETAILS) or employee.user_id == viewer.pk or manages_directly(viewer, employee)


def sees_emergency_contact(viewer, employee) -> bool:
    """Emergency contact: HR, admins and the person only."""
    return has(viewer, P.VIEW_PERSONAL_DETAILS) or employee.user_id == viewer.pk


def sees_history(viewer, employee) -> bool:
    """Employment history: HR, admins, the person and their direct manager."""
    return has(viewer, P.MANAGE_EMPLOYEES) or employee.user_id == viewer.pk or manages_directly(viewer, employee)
