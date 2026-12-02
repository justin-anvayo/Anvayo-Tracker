"""
Permission matrix: every role against every protected action, through the real API.

MATRIX is the contract. docs/PERMISSIONS.md is the readable copy. If you change a rule in
apps/accounts/rbac.py, change the row here and the doc together.

The world each test runs in:
- one user per role, all members of project MAIN (none of them its lead)
- `other`: a developer colleague who leads MAIN, reports to nobody, and is the only member of SECRET
- each actor has one MAIN issue assigned to them; `other` has one too
"""
from datetime import date, timedelta

import pytest
from rest_framework.test import APIClient

from apps.accounts.models import Role, User
from apps.employees.models import Department, Employee
from apps.leave.models import LeaveRequest, LeaveType
from apps.projects.models import Issue, Project
from apps.timesheets.models import Timesheet, week_start

pytestmark = pytest.mark.django_db

ROLES = ["super_admin", "hr", "project_admin", "manager", "qa", "developer", "viewer"]
SA, HR, PA, MGR, QA, DEV, VIEW = ROLES
EVERYONE = set(ROLES)
WORKERS = EVERYONE - {VIEW}


def _emp(email, role, dept, code, manager=None, phone=""):
    # No password: hashing one per user would make this ~230-test matrix take minutes.
    user = User.objects.create_user(email=email, first_name=email.split("@")[0].title(),
                                    last_name="Test", role=role)
    return Employee.objects.create(user=user, emp_code=code, department=dept, designation="Staff",
                                   join_date=date(2026, 1, 1), manager=manager, phone=phone)


@pytest.fixture
def world(db):
    dept = Department.objects.create(name="Engineering")
    other = _emp("other@test.com", Role.DEVELOPER, dept, "X000", phone="+91 90000 00000")
    actors = {r: _emp(f"{r}@test.com", r, dept, f"X{i + 1:03}") for i, r in enumerate(ROLES)}
    main = Project.objects.create(key="MAIN", name="Main", lead=other.user)
    main.members.add(other.user, *(e.user for e in actors.values()))
    secret = Project.objects.create(key="SECRET", name="Secret")
    secret.members.add(other.user)
    own = {r: Issue.objects.create(project=main, title=f"{r} task", assignee=e.user, reporter=other.user)
           for r, e in actors.items()}
    w = type("World", (), {})()
    w.dept, w.other, w.actors, w.main, w.secret, w.own = dept, other, actors, main, secret, own
    w.others_issue = Issue.objects.create(project=main, title="other's task", assignee=other.user, reporter=other.user)
    w.unassigned = Issue.objects.create(project=main, title="nobody's", reporter=other.user)
    return w


def _client(user):
    c = APIClient()
    c.force_authenticate(user)
    return c


def _future_weekday(days=14):
    d = date.today() + timedelta(days=days)
    while d.weekday() >= 5:
        d += timedelta(days=1)
    return d


# --- actions: each returns the HTTP response for `role` attempting it ---------------------------

def employee_create(c, w, role):
    return c.post("/api/employees/", {
        "emp_code": "N001", "first_name": "New", "last_name": "Hire", "email": "new@test.com", "role": "developer",
        "department": w.dept.id, "designation": "Engineer", "join_date": "2026-12-01",
    }, format="json")


def employee_edit(c, w, role):
    return c.patch(f"/api/employees/{w.other.id}/", {"designation": "Senior Engineer"}, format="json")


def employee_offboard(c, w, role):
    return c.delete(f"/api/employees/{w.other.id}/")


def employee_grant_super_admin(c, w, role):
    return c.patch(f"/api/employees/{w.other.id}/", {"role": "super_admin"}, format="json")


def employee_change_own_role(c, w, role):
    new = "developer" if role != DEV else "qa"
    return c.patch(f"/api/employees/{w.actors[role].id}/", {"role": new}, format="json")


def employee_see_phone(c, w, role):
    res = c.get(f"/api/employees/{w.other.id}/")
    res.status_code = 200 if res.data.get("phone") else 403  # visible = allowed
    return res


def department_create(c, w, role):
    return c.post("/api/departments/", {"name": "Design"}, format="json")


def leave_type_create(c, w, role):
    return c.post("/api/leave/types/", {"name": "Comp off", "code": "CO", "annual_quota": 2}, format="json")


def holiday_create(c, w, role):
    return c.post("/api/leave/holidays/", {"date": "2027-03-14", "name": "Holi"}, format="json")


def project_create(c, w, role):
    return c.post("/api/projects/", {"key": "NEW", "name": "New"}, format="json")


def project_edit(c, w, role):
    return c.patch(f"/api/projects/{w.main.id}/", {"description": "Changed"}, format="json")


def project_add_member(c, w, role):
    members = list(w.main.members.values_list("pk", flat=True))
    newcomer = _emp("newcomer@test.com", Role.DEVELOPER, w.dept, "X900")
    return c.patch(f"/api/projects/{w.main.id}/", {"members": [*members, newcomer.user.id]}, format="json")


def project_view_non_member(c, w, role):
    return c.get(f"/api/projects/{w.secret.id}/")


def issue_create(c, w, role):
    return c.post("/api/issues/", {"project": w.main.id, "title": "New bug", "type": "bug"}, format="json")


def issue_create_non_member_project(c, w, role):
    return c.post("/api/issues/", {"project": w.secret.id, "title": "Sneaky"}, format="json")


def issue_edit_own(c, w, role):
    return c.patch(f"/api/issues/{w.own[role].id}/", {"status": "in_progress"}, format="json")


def issue_edit_others(c, w, role):
    return c.patch(f"/api/issues/{w.others_issue.id}/", {"title": "Renamed"}, format="json")


def issue_assign_to_colleague(c, w, role):
    return c.patch(f"/api/issues/{w.unassigned.id}/", {"assignee": w.other.user.id}, format="json")


def issue_assign_to_non_member(c, w, role):
    outsider = _emp("outsider@test.com", Role.DEVELOPER, w.dept, "X901")
    return c.patch(f"/api/issues/{w.unassigned.id}/", {"assignee": outsider.user.id}, format="json")


def issue_delete_others(c, w, role):
    return c.delete(f"/api/issues/{w.others_issue.id}/")


def issue_comment(c, w, role):
    return c.post(f"/api/issues/{w.others_issue.id}/comments/", {"body": "Looks good"}, format="json")


def time_log(c, w, role):
    return c.post("/api/time/entries/", {"issue": w.own[role].id, "date": date.today().isoformat(), "minutes": 60}, format="json")


def time_view_non_report(c, w, role):
    return c.get(f"/api/time/week/?user={w.other.user.id}")


def timesheet_approve_non_report(c, w, role):
    sheet = Timesheet.objects.create(user=w.other.user, week_start=week_start(date.today()) - timedelta(days=7), status="submitted")
    return c.post(f"/api/time/timesheets/{sheet.id}/approve/", {}, format="json")


def leave_apply(c, w, role):
    d = _future_weekday()
    return c.post("/api/leave/requests/", {"leave_type": LeaveType.objects.filter(annual_quota__gt=0).first().id,
                                           "start_date": d.isoformat(), "end_date": d.isoformat()}, format="json")


def leave_approve_non_report(c, w, role):
    d = _future_weekday()
    req = LeaveRequest.objects.create(user=w.other.user, leave_type=LeaveType.objects.first(), start_date=d, end_date=d, days=1)
    return c.post(f"/api/leave/requests/{req.id}/approve/", {}, format="json")


def announce(c, w, role):
    return c.post("/api/notifications/announce/", {"title": "Hello"}, format="json")


def report(name):
    def _r(c, w, role):
        return c.get(f"/api/reports/{name}/")
    _r.__name__ = f"report_{name}"
    return _r


MATRIX = [
    # action,                         roles allowed
    (employee_create,                 {SA, HR}),
    (employee_edit,                   {SA, HR}),
    (employee_offboard,               {SA, HR}),
    (employee_grant_super_admin,      {SA}),
    (employee_change_own_role,        {SA}),
    (employee_see_phone,              {SA, HR}),
    (department_create,               {SA, HR}),
    (leave_type_create,               {SA, HR}),
    (holiday_create,                  {SA, HR}),
    (project_create,                  {SA, PA}),
    (project_edit,                    {SA, PA}),
    (project_add_member,              {SA, PA}),
    (project_view_non_member,         {SA, HR, PA}),
    (issue_create,                    WORKERS),
    (issue_create_non_member_project, {SA, PA}),
    (issue_edit_own,                  WORKERS),
    (issue_edit_others,               {SA, PA, MGR, QA}),
    (issue_assign_to_colleague,       {SA, PA, MGR, QA}),
    (issue_assign_to_non_member,      set()),
    (issue_delete_others,             {SA, PA}),
    (issue_comment,                   WORKERS),
    (time_log,                        WORKERS),
    (time_view_non_report,            {SA, HR, PA}),
    (timesheet_approve_non_report,    {SA}),
    (leave_apply,                     EVERYONE),
    (leave_approve_non_report,        {SA, HR}),
    (announce,                        {SA, HR}),
    (report("employees"),             {SA, HR, MGR}),
    (report("joiners_leavers"),       {SA, HR}),
    (report("departments"),           {SA, HR}),
    (report("tasks"),                 {SA, PA, MGR}),
    (report("workload"),              {SA, PA, MGR}),
    (report("qa"),                    {SA, PA, MGR, QA}),
    (report("bugs"),                  {SA, PA, MGR, QA}),
    (report("projects"),              {SA, PA, MGR}),
    (report("time"),                  {SA, HR, PA, MGR, QA, DEV}),
    (report("leave"),                 {SA, HR, MGR}),
    (report("overview"),              {SA, HR}),
]


@pytest.mark.parametrize("role", ROLES)
@pytest.mark.parametrize("action,allowed", MATRIX, ids=[a.__name__ for a, _ in MATRIX])
def test_permission_matrix(world, role, action, allowed):
    res = action(_client(world.actors[role].user), world, role)
    ok = 200 <= res.status_code < 300
    expected = role in allowed
    assert ok == expected, f"{role} {action.__name__}: got {res.status_code} {getattr(res, 'data', '')}"
    if not expected:
        assert res.status_code in (400, 403, 404), res.status_code  # refused, never a server error


# --- relationships: reporting line and ownership ------------------------------------------------

def test_manager_approves_direct_reports_only(world):
    mgr = world.actors[MGR]
    report_ = _emp("report@test.com", Role.DEVELOPER, world.dept, "X300", manager=mgr)
    d = _future_weekday()
    lt = LeaveType.objects.first()
    mine = LeaveRequest.objects.create(user=report_.user, leave_type=lt, start_date=d, end_date=d, days=1)
    theirs = LeaveRequest.objects.create(user=world.other.user, leave_type=lt, start_date=d, end_date=d, days=1)
    c = _client(mgr.user)
    assert c.post(f"/api/leave/requests/{mine.id}/approve/").status_code == 200
    assert c.post(f"/api/leave/requests/{theirs.id}/approve/").status_code in (403, 404)

    ws = week_start(date.today()) - timedelta(days=7)
    sheet = Timesheet.objects.create(user=report_.user, week_start=ws, status="submitted")
    assert c.post(f"/api/time/timesheets/{sheet.id}/approve/").status_code == 200
    assert c.get(f"/api/time/week/?user={report_.user.id}").status_code == 200
    assert c.get("/api/auth/me/").data["permissions"]["approve_leave"] is True


def test_manager_follows_and_assigns_in_reports_projects(world):
    mgr = world.actors[MGR]
    world.other.manager = mgr
    world.other.save()
    c = _client(mgr.user)
    assert c.get(f"/api/projects/{world.secret.id}/").status_code == 200
    issue = Issue.objects.create(project=world.secret, title="report's work", reporter=world.other.user)
    assert c.patch(f"/api/issues/{issue.id}/", {"assignee": world.other.user.id}, format="json").status_code == 200
    # A developer with no reports still can't see it.
    assert _client(world.actors[DEV].user).get(f"/api/projects/{world.secret.id}/").status_code == 404


def test_developer_picks_up_unassigned_but_cannot_hand_off(world):
    dev = world.actors[DEV].user
    c = _client(dev)
    assert c.patch(f"/api/issues/{world.unassigned.id}/", {"assignee": dev.id}, format="json").status_code == 200
    res = c.patch(f"/api/issues/{world.unassigned.id}/", {"assignee": world.other.user.id}, format="json")
    assert res.status_code == 403
    assert c.patch(f"/api/issues/{world.unassigned.id}/", {"assignee": None}, format="json").status_code == 200


def test_project_lead_manages_own_project(world):
    lead = _client(world.other.user)
    assert lead.patch(f"/api/projects/{world.main.id}/", {"description": "Lead's notes"}, format="json").status_code == 200
    assert lead.post("/api/projects/", {"key": "LEAD", "name": "Nope"}, format="json").status_code == 403


def test_viewer_cannot_be_assigned(world):
    viewer = world.actors[VIEW].user
    res = _client(world.actors[PA].user).patch(f"/api/issues/{world.unassigned.id}/", {"assignee": viewer.id}, format="json")
    assert res.status_code == 400


def test_issue_permissions_sent_to_ui(world):
    dev = _client(world.actors[DEV].user)
    assert dev.get(f"/api/issues/{world.own[DEV].id}/").data["permissions"] == {
        "edit": True, "assign": False, "delete": False, "comment": True, "verify": False, "moderate": False,
        "collaborate": True, "override_workflow": False,
    }
    assert dev.get(f"/api/issues/{world.others_issue.id}/").data["permissions"]["edit"] is False
    qa = _client(world.actors[QA].user).get(f"/api/issues/{world.others_issue.id}/").data["permissions"]
    assert qa["assign"] and qa["verify"]


def test_manager_sees_phone_of_direct_report(world):
    mgr = world.actors[MGR]
    world.other.manager = mgr
    world.other.save()
    assert _client(mgr.user).get(f"/api/employees/{world.other.id}/").data["phone"]
    assert _client(world.other.user).get(f"/api/employees/{world.other.id}/").data["phone"]  # own record


def test_hr_cannot_touch_super_admin(world):
    hr = _client(world.actors[HR].user)
    sa = world.actors[SA]
    assert hr.patch(f"/api/employees/{sa.id}/", {"designation": "x"}, format="json").status_code == 400
    assert hr.delete(f"/api/employees/{sa.id}/").status_code == 403


def test_reporting_loop_is_blocked(world):
    mgr, dev = world.actors[MGR], world.actors[DEV]
    dev.manager = mgr
    dev.save()
    res = _client(world.actors[HR].user).patch(f"/api/employees/{mgr.id}/", {"manager": dev.id}, format="json")
    assert res.status_code == 400 and "loop" in str(res.data["manager"])


def test_admin_flags_follow_role(world):
    sa = world.actors[SA].user
    assert sa.is_superuser and sa.is_staff
    _client(sa).patch(f"/api/employees/{world.actors[MGR].id}/", {"role": "super_admin"}, format="json")
    promoted = User.objects.get(pk=world.actors[MGR].user.pk)
    assert promoted.is_superuser
    _client(sa).patch(f"/api/employees/{world.actors[MGR].id}/", {"role": "developer"}, format="json")
    demoted = User.objects.get(pk=world.actors[MGR].user.pk)
    assert not demoted.is_superuser and not demoted.is_staff


def test_offboarding_sets_exit_date(world):
    _client(world.actors[HR].user).delete(f"/api/employees/{world.other.id}/")
    world.other.refresh_from_db()
    assert world.other.status == "resigned" and world.other.exit_date == date.today()


@pytest.mark.parametrize("role", ROLES)
def test_me_matches_rbac(world, role):
    from apps.accounts.rbac import ROLE_PERMISSIONS, allowed_reports

    user = world.actors[role].user
    perms = _client(user).get("/api/auth/me/").data["permissions"]
    granted = {k for k, v in perms.items() if v is True}
    for perm in ROLE_PERMISSIONS[role]:
        assert perm in granted
    assert perms["reports"] == allowed_reports(user)


def test_assignable_people_are_project_workers(world):
    outsider = _emp("outsider@test.com", Role.DEVELOPER, world.dept, "X902")
    c = _client(world.actors[PA].user)
    ids = {u["id"] for u in c.get(f"/api/people/?assignable_to={world.main.id}").data}
    assert world.other.user.id in ids and world.actors[DEV].user.id in ids
    assert world.actors[VIEW].user.id not in ids  # viewers can't take work
    assert outsider.user.id not in ids  # not on the project
    # A project you can't see returns nobody.
    assert _client(world.actors[DEV].user).get(f"/api/people/?assignable_to={world.secret.id}").data == []
