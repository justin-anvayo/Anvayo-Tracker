"""QA bug module: registration, lifecycle rules, evidence, dashboards and reports."""
from datetime import date, timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.accounts.models import Role
from apps.notifications.models import Notification
from apps.projects.models import Bug, Issue, Project
from conftest import make_employee

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = tmp_path / "private"


@pytest.fixture
def qa(department):
    return make_employee("qa@test.com", Role.QA, department, "T070")


@pytest.fixture
def project(manager, developer, qa):
    p = Project.objects.create(key="APP", name="App", lead=manager.user)
    p.members.add(developer.user, qa.user, manager.user)
    return p


def report(client, project, **extra):
    data = {"project": project.id, "title": "Checkout button does nothing", "steps_to_reproduce": "1. Add item\n2. Click Pay",
            "expected_result": "Payment page", "actual_result": "Nothing happens", "severity": "critical",
            "environment": "production", "platform": "web", "browser": "Chrome", "browser_version": "131", "os": "macOS 15", **extra}
    res = client.post("/api/bugs/", data, format="json")
    assert res.status_code == 201, res.data
    return res.data


def move(client, bug, to, **extra):
    return client.post(f"/api/bugs/{bug['id']}/transition/", {"to": to, **extra}, format="json")


def state(bug):
    return Bug.objects.get(pk=bug["id"]).status


def test_qa_registers_and_assigns_developer(project, qa, developer, client_for):
    shot = SimpleUploadedFile("screen.png", b"\x89PNG", content_type="image/png")
    video = SimpleUploadedFile("repro.mp4", b"\x00\x00\x00\x18ftypmp42", content_type="video/mp4")
    res = client_for(qa).post("/api/bugs/", {
        "project": project.id, "title": "Crash on login", "steps_to_reproduce": "Open app", "actual_result": "Crash",
        "severity": "major", "platform": "android", "device": "Pixel 8", "os": "Android 15",
        "assignee": developer.user.id, "files": [shot, video], "caption": "Seen on first launch",
    }, format="multipart")
    assert res.status_code == 201, res.data
    bug = res.data["bug"]
    assert bug["code"].startswith("BUG-") and bug["status"] == "assigned" and bug["qa_owner"] == qa.user.id
    assert res.data["type"] == "bug" and res.data["status"] == "todo"
    assert {a["kind"] for a in res.data["attachments"]} == {"image", "video"}
    assert Notification.objects.filter(recipient=developer.user, verb="bug_assigned", title__startswith=bug["code"]).exists()

    found = client_for(developer).get(f"/api/bugs/?key={bug['code'].lower()}").data["results"]
    assert [b["id"] for b in found] == [res.data["id"]]
    assert client_for(developer).get(f"/api/issues/?key={bug['code']}").data["count"] == 1


def test_steps_and_actual_result_required(project, qa, client_for):
    res = client_for(qa).post("/api/bugs/", {"project": project.id, "title": "x", "actual_result": "y"}, format="json")
    assert res.status_code == 400 and "steps_to_reproduce" in res.data


def test_full_happy_path(project, qa, developer, client_for):
    q, d = client_for(qa), client_for(developer)
    bug = report(q, project, assignee=developer.user.id)
    assert move(d, bug, "in_progress").status_code == 200
    assert move(d, bug, "fixed").status_code == 400  # needs fix details
    assert move(d, bug, "fixed", fix_details="Bound click handler; added test").status_code == 200
    assert Notification.objects.filter(recipient=qa.user, verb="bug_ready_for_qa").exists()
    assert Issue.objects.get(pk=bug["id"]).status == "in_review"

    assert move(d, bug, "verified").status_code == 403  # developers never verify
    assert move(q, bug, "under_qa").status_code == 200
    res = move(q, bug, "verified")
    assert res.status_code == 200 and res.data["bug"]["status"] == "verified" and res.data["status"] == "done"
    assert Bug.objects.get(pk=bug["id"]).closed_at is not None


def test_reopen_needs_reason_and_counts(project, qa, developer, client_for):
    q, d = client_for(qa), client_for(developer)
    bug = report(q, project, assignee=developer.user.id)
    move(d, bug, "in_progress")
    move(d, bug, "fixed", fix_details="done")
    assert move(q, bug, "reopened").status_code == 400
    res = move(q, bug, "reopened", comment="Still fails on Safari")
    assert res.status_code == 200 and res.data["bug"]["reopen_count"] == 1
    assert Notification.objects.filter(recipient=developer.user, verb="bug_reopened").exists()
    assert any("Still fails on Safari" in c["body"] for c in d.get(f"/api/issues/{bug['id']}/comments/").data)
    assert move(d, bug, "in_progress").status_code == 200


def test_developer_cannot_skip_steps_or_touch_others_bugs(project, qa, developer, department, client_for):
    other = make_employee("dev2@test.com", Role.DEVELOPER, department, "T071")
    project.members.add(other.user)
    bug = report(client_for(qa), project, assignee=developer.user.id)
    assert move(client_for(developer), bug, "verified").status_code == 400  # not a valid move from Assigned
    assert move(client_for(other), bug, "in_progress").status_code == 403
    res = client_for(developer).patch(f"/api/issues/{bug['id']}/", {"status": "done"}, format="json")
    assert res.status_code == 400 and "QA workflow" in str(res.data)


def test_qa_who_fixed_cannot_verify_own_fix(project, qa, department, client_for):
    qa2 = make_employee("qa2@test.com", Role.QA, department, "T072")
    project.members.add(qa2.user)
    q = client_for(qa)
    bug = report(q, project, assignee=qa.user.id)
    move(q, bug, "in_progress")
    move(q, bug, "fixed", fix_details="x")
    res = move(q, bug, "verified")
    assert res.status_code == 403 and "someone else" in str(res.data)
    assert move(client_for(qa2), bug, "verified").status_code == 200


def test_duplicate_and_dismissals(project, qa, developer, client_for):
    q, d = client_for(qa), client_for(developer)
    first = report(q, project)
    second = report(q, project, assignee=developer.user.id)
    assert move(d, second, "duplicate").status_code == 400
    res = move(d, second, "duplicate", duplicate_of=first["bug"]["code"])
    assert res.status_code == 200 and res.data["bug"]["duplicate_of_code"] == first["bug"]["code"]
    assert q.get(f"/api/bugs/{first['id']}/").data["bug"]["duplicates"][0]["code"] == second["bug"]["code"]
    third = report(q, project, assignee=developer.user.id)
    assert move(d, third, "cannot_reproduce").status_code == 400
    assert move(d, third, "cannot_reproduce", comment="Works on 131.0.2").status_code == 200
    assert move(q, third, "reopened", comment="Video attached").status_code == 200


def test_assignment_drives_open_and_assigned(project, qa, developer, client_for):
    q = client_for(qa)
    bug = report(q, project)
    assert state(bug) == "open"
    q.patch(f"/api/bugs/{bug['id']}/", {"assignee": developer.user.id, "severity": "minor"}, format="json")
    assert state(bug) == "assigned"
    q.patch(f"/api/bugs/{bug['id']}/", {"assignee": ""}, format="json")
    assert state(bug) == "open"
    hist = q.get(f"/api/bugs/{bug['id']}/reassignments/").data
    assert [h["to"] for h in hist] == [developer.user.full_name, "Unassigned"]
    actions = {a["action"] for a in q.get(f"/api/issues/{bug['id']}/activity/").data}
    assert {"severity", "bug status", "assignee"} <= actions


def test_only_qa_and_managers_change_qa_owner(project, qa, developer, client_for):
    bug = report(client_for(qa), project, assignee=developer.user.id)
    res = client_for(developer).patch(f"/api/bugs/{bug['id']}/", {"qa_owner": ""}, format="json")
    assert res.status_code == 403
    res = client_for(qa).patch(f"/api/bugs/{bug['id']}/", {"qa_owner": developer.user.id}, format="json")
    assert res.status_code == 400  # must be someone in QA


def test_filters(project, qa, developer, client_for):
    q = client_for(qa)
    crit = report(q, project, assignee=developer.user.id)
    report(q, project, severity="minor", environment="staging", platform="ios")
    ids = lambda qs: [b["id"] for b in q.get(f"/api/bugs/?{qs}").data["results"]]
    assert ids("severity=critical") == [crit["id"]]
    assert len(ids("environment=staging,production")) == 2
    assert ids(f"assignee={developer.user.id}") == [crit["id"]]
    assert ids("state=open") != [crit["id"]]


def test_dashboards_and_reports(project, qa, developer, manager, client_for):
    q, d = client_for(qa), client_for(developer)
    bug = report(q, project, assignee=developer.user.id, due_date=(date.today() - timedelta(days=1)).isoformat())
    move(d, bug, "in_progress")
    move(d, bug, "fixed", fix_details="ok")

    dev_dash = d.get("/api/bugs/dashboard/").data
    assert dev_dash["as"] == "developer" and dev_dash["counts"]["with_qa"] == 1
    qa_dash = q.get("/api/bugs/dashboard/").data
    assert qa_dash["as"] == "qa" and qa_dash["counts"]["to_test"] == 1 and qa_dash["team"]["critical_open"] == 1

    move(q, bug, "reopened", comment="nope")
    move(d, bug, "in_progress")
    move(d, bug, "fixed", fix_details="really")
    move(q, bug, "verified")
    data = client_for(manager).get("/api/bugs/report/").data
    assert data["totals"]["reported"] == 1 and data["totals"]["closed"] == 1 and data["totals"]["reopened"] == 1
    assert data["totals"]["avg_resolution_days"] is not None
    assert data["by_developer"][0]["user"]["id"] == developer.user.id and data["by_developer"][0]["reopened"] == 1
    assert data["by_qa"][0]["verified"] == 1
    assert d.get("/api/bugs/report/").status_code == 403


def test_existing_generic_bug_gets_record(project, developer, client_for):
    res = client_for(developer).post("/api/issues/", {"project": project.id, "title": "Old style", "type": "bug"}, format="json")
    assert res.status_code == 201 and res.data["bug"]["status"] == "open"
