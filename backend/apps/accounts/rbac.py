"""
Role-based access control: the one table that says what each role may do.

Access is decided in two layers:

1. Role permissions (ROLE_PERMISSIONS below): what a role may do anywhere.
2. Relationships, checked on top of the role:
   - project membership / lead   -> apps/projects/permissions.py
   - reporting line (manager)    -> apps/employees/access.py
   - ownership (assignee, reporter, author, own records)

Every API check goes through `has()` or the relationship helpers, and /api/auth/me/
sends the same answers to the frontend, so the UI never decides on its own.
docs/PERMISSIONS.md is the readable version of this file; apps/accounts/tests/test_rbac.py
tests every role against every protected action.
"""
from .models import Role


class P:
    """Permission names."""

    MANAGE_EMPLOYEES = "manage_employees"            # add, edit, offboard employees; send invites
    VIEW_PERSONAL_DETAILS = "view_personal_details"  # everyone's phone number
    MANAGE_DEPARTMENTS = "manage_departments"
    MANAGE_LEAVE_SETTINGS = "manage_leave_settings"  # leave types, quotas, holidays
    APPROVE_ALL_LEAVE = "approve_all_leave"          # not just direct reports
    APPROVE_ALL_TIME = "approve_all_time"
    VIEW_ALL_TIME = "view_all_time"
    SEE_ALL_PROJECTS = "see_all_projects"            # read every project, member or not
    MANAGE_ALL_PROJECTS = "manage_all_projects"      # create projects; edit any project and its members
    WORK_ON_ISSUES = "work_on_issues"                # create issues, comment, edit own issues (in projects they work on)
    MANAGE_ISSUES = "manage_issues"                  # edit and assign any issue in projects they work on
    VERIFY_BUGS = "verify_bugs"                      # QA: verify fixes, reopen bugs
    LOG_TIME = "log_time"                            # log hours, submit timesheets
    CORRECT_TIMESHEETS = "correct_timesheets"        # reopen or correct approved timesheets (audited)
    ANNOUNCE = "announce"
    VIEW_COMPANY_OVERVIEW = "view_company_overview"  # the company-wide admin dashboard
    GRANT_SUPER_ADMIN = "grant_super_admin"          # give or take the Super Admin role


ALL = frozenset(v for k, v in vars(P).items() if k.isupper())

ROLE_PERMISSIONS: dict[str, frozenset[str]] = {
    Role.SUPER_ADMIN: ALL,
    Role.HR: frozenset({
        P.MANAGE_EMPLOYEES, P.VIEW_PERSONAL_DETAILS, P.MANAGE_DEPARTMENTS, P.MANAGE_LEAVE_SETTINGS,
        P.APPROVE_ALL_LEAVE, P.VIEW_ALL_TIME, P.SEE_ALL_PROJECTS, P.WORK_ON_ISSUES, P.LOG_TIME, P.ANNOUNCE,
        P.VIEW_COMPANY_OVERVIEW,
    }),
    Role.PROJECT_ADMIN: frozenset({
        P.SEE_ALL_PROJECTS, P.MANAGE_ALL_PROJECTS, P.WORK_ON_ISSUES, P.MANAGE_ISSUES, P.VIEW_ALL_TIME, P.LOG_TIME,
    }),
    Role.MANAGER: frozenset({P.WORK_ON_ISSUES, P.MANAGE_ISSUES, P.LOG_TIME}),
    Role.QA: frozenset({P.WORK_ON_ISSUES, P.MANAGE_ISSUES, P.VERIFY_BUGS, P.LOG_TIME}),
    Role.DEVELOPER: frozenset({P.WORK_ON_ISSUES, P.LOG_TIME}),
    Role.VIEWER: frozenset(),
}

# Which roles may open which report. Every report also limits its rows to what the viewer may see:
# managers get their direct reports / their projects, developers only their own time.
REPORTS: dict[str, tuple[str, ...]] = {
    "employees": (Role.SUPER_ADMIN, Role.HR, Role.MANAGER),
    "joiners_leavers": (Role.SUPER_ADMIN, Role.HR),
    "departments": (Role.SUPER_ADMIN, Role.HR),
    "tasks": (Role.SUPER_ADMIN, Role.PROJECT_ADMIN, Role.MANAGER),
    "workload": (Role.SUPER_ADMIN, Role.PROJECT_ADMIN, Role.MANAGER),
    "qa": (Role.SUPER_ADMIN, Role.PROJECT_ADMIN, Role.MANAGER, Role.QA),
    "bugs": (Role.SUPER_ADMIN, Role.PROJECT_ADMIN, Role.MANAGER, Role.QA),
    "projects": (Role.SUPER_ADMIN, Role.PROJECT_ADMIN, Role.MANAGER),
    "time": (Role.SUPER_ADMIN, Role.HR, Role.PROJECT_ADMIN, Role.MANAGER, Role.QA, Role.DEVELOPER),
    "leave": (Role.SUPER_ADMIN, Role.HR, Role.MANAGER),
}


def permissions_of(user) -> frozenset[str]:
    if not (user and user.is_authenticated and user.is_active):
        return frozenset()
    return ROLE_PERMISSIONS.get(user.role, frozenset())


def has(user, perm: str) -> bool:
    return perm in permissions_of(user)


def is_admin(user) -> bool:
    return bool(user and user.is_authenticated and user.role == Role.SUPER_ADMIN)


def allowed_reports(user) -> list[str]:
    if not (user and user.is_authenticated and user.is_active):
        return []
    return [name for name, roles in REPORTS.items() if user.role in roles]
