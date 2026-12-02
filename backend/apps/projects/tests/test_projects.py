import pytest

from apps.accounts.models import Role
from conftest import make_employee
from apps.notifications.models import Notification
from apps.projects.models import Issue, Project

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def project(manager, developer):
    p = Project.objects.create(key="WEB", name="Web", lead=manager.user)
    p.members.add(developer.user)
    return p


def test_project_admin_creates_project_manager_and_developer_cannot(manager, developer, department, client_for):
    data = {"key": "app", "name": "App"}
    assert client_for(developer).post("/api/projects/", data, format="json").status_code == 403
    assert client_for(manager).post("/api/projects/", data, format="json").status_code == 403
    pa = make_employee("pa@test.com", Role.PROJECT_ADMIN, department, "T020")
    res = client_for(pa).post("/api/projects/", data, format="json")
    assert res.status_code == 201 and res.data["key"] == "APP"


def test_issue_keys_increment_per_project(project, developer, client_for):
    c = client_for(developer)
    a = c.post("/api/issues/", {"project": project.id, "title": "One"}, format="json").data
    b = c.post("/api/issues/", {"project": project.id, "title": "Two"}, format="json").data
    assert (a["key"], b["key"]) == ("WEB-1", "WEB-2")


def test_assign_status_and_comment_notify(project, manager, developer, client_for):
    c = client_for(manager)
    issue = c.post("/api/issues/", {"project": project.id, "title": "Bug", "assignee": developer.user.id}, format="json").data
    assert Notification.objects.filter(recipient=developer.user, verb="issue_assigned").exists()

    client_for(developer).patch(f"/api/issues/{issue['id']}/", {"status": "done"}, format="json")
    assert Issue.objects.get(pk=issue["id"]).resolved_at is not None
    assert Notification.objects.filter(recipient=manager.user, verb="issue_completed").exists()

    client_for(developer).post(f"/api/issues/{issue['id']}/comments/", {"body": "Fixed"}, format="json")
    assert Notification.objects.filter(recipient=manager.user, verb="issue_commented").exists()


def test_viewer_is_read_only(project, department, client_for):
    viewer = make_employee("viewer@test.com", Role.VIEWER, department, "T009")
    res = client_for(viewer).post("/api/issues/", {"project": project.id, "title": "X"}, format="json")
    assert res.status_code == 403


def test_dashboard_counts(project, developer, client_for):
    Issue.objects.create(project=project, title="a", assignee=developer.user)
    Issue.objects.create(project=project, title="b", status="done")
    data = client_for(developer).get("/api/dashboard/").data
    assert data["totals"]["total"] == 2
    assert data["totals"]["done"] == 1
    assert data["totals"]["mine_open"] == 1
    assert len(data["trend"]) == 14


def test_dashboard_task_counts_leave_bugs_to_the_bug_count(project, developer, client_for):
    """The headline counts match the Tasks tab (no bugs); open bugs are counted on their own."""
    Issue.objects.create(project=project, title="task", assignee=developer.user)
    Issue.objects.create(project=project, title="bug", type="bug", assignee=developer.user)
    totals = client_for(developer).get("/api/dashboard/").data["totals"]
    assert (totals["total"], totals["open"], totals["mine_open"], totals["bugs_open"]) == (1, 1, 1, 1)


def test_developer_only_sees_member_projects(project, manager, developer, client_for):
    secret = Project.objects.create(key="OPS", name="Ops")
    Issue.objects.create(project=project, title="visible")
    Issue.objects.create(project=secret, title="hidden")

    dev = client_for(developer)
    assert [p["key"] for p in dev.get("/api/projects/").data] == ["WEB"]
    assert [i["title"] for i in dev.get("/api/issues/").data["results"]] == ["visible"]
    assert dev.post("/api/issues/", {"project": secret.id, "title": "x"}, format="json").status_code == 400
    assert dev.get("/api/dashboard/").data["scope"] == "member"

    # Managers see the projects they lead or belong to, not everything; project admins see all.
    assert [p["key"] for p in client_for(manager).get("/api/projects/").data] == ["WEB"]
    pa = make_employee("pa@test.com", Role.PROJECT_ADMIN, developer.department, "T020")
    assert len(client_for(pa).get("/api/projects/").data) == 2


def test_people_dashboard_only_for_hr(hr, developer, client_for):
    assert client_for(hr).get("/api/dashboard/").data["people"]["headcount"] == 2
    assert client_for(developer).get("/api/dashboard/").data["people"] is None


def test_me_reports_permissions(developer, hr, client_for):
    dev = client_for(developer).get("/api/auth/me/").data["permissions"]
    assert {k: dev[k] for k in ("manage_people", "manage_projects", "all_projects", "edit_issues", "log_time", "approve_leave")} == {
        "manage_people": False, "manage_projects": False, "all_projects": False, "edit_issues": True, "log_time": True, "approve_leave": False,
    }
    assert dev["reports"] == ["time"]  # their own time only
    assert client_for(hr).get("/api/auth/me/").data["permissions"]["manage_people"] is True
