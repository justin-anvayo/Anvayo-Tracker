"""Developer workspace: /api/workspace/ counts only the caller's own work, never other people's or hidden projects."""
from datetime import timedelta

import pytest
from django.utils import timezone

from apps.accounts.models import Role
from apps.projects.models import Bug, Issue, Project
from apps.timesheets.models import Timesheet, week_start
from conftest import make_employee

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def project(manager, developer):
    p = Project.objects.create(key="WEB", name="Web", lead=manager.user)
    p.members.add(developer.user, manager.user)
    return p


def test_workspace_counts_only_my_visible_work(project, manager, developer, department, client_for):
    today = timezone.localdate()
    lead, dev = client_for(manager), client_for(developer)
    other = make_employee("other@test.com", Role.DEVELOPER, department, "T010")
    project.members.add(other.user)

    def task(**kw):
        res = lead.post("/api/issues/", {"project": project.id, "title": "T", "assignee": developer.user.id, **kw}, format="json")
        assert res.status_code == 201, res.data
        return res.data

    task(status="todo")
    task(status="in_progress", due_date=str(today - timedelta(days=1)))  # overdue
    task(status="done")
    task(status="todo", due_date=str(today))  # due this week
    lead.post("/api/issues/", {"project": project.id, "title": "Not mine", "assignee": other.user.id}, format="json")
    bug = lead.post("/api/bugs/", {"project": project.id, "title": "Crash", "assignee": developer.user.id,
                                   "steps_to_reproduce": "1", "actual_result": "boom", "severity": "critical"}, format="json")
    assert bug.status_code == 201, bug.data

    # Work in a project the developer is no longer a member of must not leak into their numbers.
    hidden = Project.objects.create(key="SEC", name="Secret", lead=manager.user)
    Issue.objects.create(project=hidden, number=1, title="hidden", assignee=developer.user, reporter=manager.user)

    data = dev.get("/api/workspace/").data
    assert data["tasks"] == {"total": 4, "pending": 2, "in_progress": 1, "blocked": 0, "completed": 1, "completed_this_week": 1}
    assert data["overdue"] == 1 and data["due_this_week"] == 1
    assert data["bugs"]["assigned"] == 1 and data["bugs"]["critical"] == 1 and data["bugs"]["awaiting_qa"] == 0

    Bug.objects.filter(pk=bug.data["id"]).update(status=Bug.State.FIXED)
    assert dev.get("/api/workspace/").data["bugs"] == {"assigned": 0, "reopened": 0, "awaiting_qa": 1, "critical": 1, "overdue": 0}

    # The other developer sees only their one task.
    assert client_for(other).get("/api/workspace/").data["tasks"]["total"] == 1


def test_assigned_by_shows_who_handed_it_over(project, manager, developer, client_for):
    lead, dev = client_for(manager), client_for(developer)
    issue = dev.post("/api/issues/", {"project": project.id, "title": "Mine"}, format="json").data
    assert dev.get(f"/api/issues/{issue['id']}/").data["assigned_by_name"] == developer.user.full_name  # created it
    lead.patch(f"/api/issues/{issue['id']}/", {"assignee": developer.user.id}, format="json")
    row = dev.get(f"/api/issues/?assignee={developer.user.id}").data["results"][0]
    assert row["assigned_by_id"] == manager.user.id and row["assigned_at"]


def test_my_timesheets_scope_excludes_reports(manager, department, client_for):
    report = make_employee("rep@test.com", Role.DEVELOPER, department, "T011", manager=manager)
    ws = week_start(timezone.localdate())
    Timesheet.objects.create(user=report.user, week_start=ws, status=Timesheet.Status.SUBMITTED)
    Timesheet.objects.create(user=manager.user, week_start=ws - timedelta(days=7), status=Timesheet.Status.APPROVED)
    lead = client_for(manager)
    mine = lead.get("/api/time/timesheets/?scope=mine").data
    rows = mine.get("results", mine)
    assert [r["user_detail"]["id"] for r in rows] == [manager.user.id]
    assert client_for(report).get("/api/time/timesheets/?scope=mine").data["count"] == 1


def test_notification_verb_in_filter_is_still_personal(manager, developer, client_for):
    from apps.notifications.services import notify
    notify(developer.user, "leave_decided", "Your leave was approved")
    notify(developer.user, "issue_assigned", "You got a task")
    notify(manager.user, "leave_decided", "Someone else's leave")
    res = client_for(developer).get("/api/notifications/?verb__in=leave_decided,timesheet_decided").data
    assert [n["title"] for n in res["results"]] == ["Your leave was approved"]
