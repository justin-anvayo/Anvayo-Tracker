"""Projects and tasks: planning fields, workflow, subtasks, checklist, dependencies, collaborators,
attachments, views, workload and notifications."""
from datetime import date, timedelta

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile

from apps.accounts.models import Role
from apps.notifications.models import Notification
from apps.projects.models import Issue, Project, ProjectModule
from conftest import make_employee

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = tmp_path / "private"


@pytest.fixture
def project(manager, developer):
    p = Project.objects.create(key="WEB", name="Web", lead=manager.user)
    p.members.add(developer.user, manager.user)
    return p


def new(client, project, **extra):
    res = client.post("/api/issues/", {"project": project.id, "title": "Task", **extra}, format="json")
    assert res.status_code == 201, res.data
    return res.data


def verbs(user):
    return set(Notification.objects.filter(recipient=user).values_list("verb", flat=True))


def test_project_planning_fields_and_progress(project, manager, developer, client_for):
    c = client_for(manager)
    res = c.patch(f"/api/projects/{project.id}/", {"status": "on_hold", "priority": 5, "start_date": "2026-12-10",
                                                     "target_date": "2026-12-01"}, format="json")
    assert res.status_code == 400 and "target_date" in res.data
    c.patch(f"/api/projects/{project.id}/", {"status": "active", "start_date": "2026-11-01", "target_date": "2026-11-20"}, format="json")
    a, b = new(c, project), new(c, project)
    new(c, project, type="bug")
    new(c, project, parent=a["id"])  # subtasks don't count toward project progress
    c.patch(f"/api/issues/{a['id']}/", {"status": "done"}, format="json")
    c.patch(f"/api/issues/{b['id']}/", {"status": "cancelled"}, format="json")
    data = c.get(f"/api/projects/{project.id}/").data
    assert data["progress"] == 50  # 1 done of 2 non-cancelled top-level issues
    assert data["bug_count"] == 1 and data["task_count"] == 3 and data["is_overdue"] is True


def test_workflow_columns_and_transitions(project, manager, developer, client_for):
    lead, dev = client_for(manager), client_for(developer)
    issue = new(dev, project)
    assert issue["status"] == "todo"
    wf = {"statuses": ["todo", "in_progress", "in_review", "done"], "transitions": {"todo": ["in_progress"]}}
    assert dev.patch(f"/api/projects/{project.id}/", {"workflow": wf}, format="json").status_code == 403
    assert lead.patch(f"/api/projects/{project.id}/", {"workflow": wf}, format="json").status_code == 200

    res = dev.patch(f"/api/issues/{issue['id']}/", {"status": "done"}, format="json")
    assert res.status_code == 400 and "can only move to" in str(res.data["status"])
    assert dev.patch(f"/api/issues/{issue['id']}/", {"status": "blocked"}, format="json").status_code == 400
    assert dev.patch(f"/api/issues/{issue['id']}/", {"status": "in_progress"}, format="json").status_code == 200
    # the lead can override to fix mistakes
    other = new(dev, project)
    assert lead.patch(f"/api/issues/{other['id']}/", {"status": "done"}, format="json").status_code == 200

    # can't switch off a column that still has tasks, or Completed
    bad = {"statuses": ["todo", "done"]}
    assert "Move these tasks first" in str(lead.patch(f"/api/projects/{project.id}/", {"workflow": bad}, format="json").data)
    assert lead.patch(f"/api/projects/{project.id}/", {"workflow": {"statuses": ["todo"]}}, format="json").status_code == 400


def test_modules_belong_to_project(project, manager, developer, client_for):
    lead = client_for(manager)
    res = lead.post("/api/modules/", {"project": project.id, "name": "Payments"}, format="json")
    assert res.status_code == 201
    assert lead.post("/api/modules/", {"project": project.id, "name": "payments"}, format="json").status_code == 400
    assert client_for(developer).post("/api/modules/", {"project": project.id, "name": "X"}, format="json").status_code == 403
    issue = new(lead, project, module=res.data["id"])
    assert issue["module_name"] == "Payments"
    other = Project.objects.create(key="OPS", name="Ops")
    foreign = ProjectModule.objects.create(project=other, name="Infra")
    assert lead.patch(f"/api/issues/{issue['id']}/", {"module": foreign.id}, format="json").status_code == 400


def test_subtasks_and_checklist_drive_progress(project, developer, client_for):
    c = client_for(developer)
    parent = new(c, project, estimate_hours="6", start_date="2026-12-01", due_date="2026-12-05")
    s1 = new(c, project, parent=parent["id"])
    new(c, project, parent=parent["id"])
    res = c.post("/api/issues/", {"project": project.id, "title": "deep", "parent": s1["id"]}, format="json")
    assert res.status_code == 400  # one level only
    c.patch(f"/api/issues/{s1['id']}/", {"status": "done"}, format="json")
    data = c.get(f"/api/issues/{parent['id']}/").data
    assert data["progress"] == 50 and len(data["subtasks"]) == 2 and data["estimate_hours"] == "6.00"

    solo = new(c, project)
    items = [c.post(f"/api/issues/{solo['id']}/checklist/", {"text": t}, format="json").data for t in ("a", "b", "c", "d")]
    c.patch(f"/api/checklist/{items[0]['id']}/", {"is_done": True}, format="json")
    assert c.get(f"/api/issues/{solo['id']}/").data["progress"] == 25
    assert c.delete(f"/api/checklist/{items[3]['id']}/").status_code == 204
    actions = [a["action"] for a in c.get(f"/api/issues/{solo['id']}/activity/").data]
    assert actions.count("checklist") == 6

    assert c.post("/api/issues/", {"project": project.id, "title": "x", "start_date": "2026-12-05",
                                   "due_date": "2026-12-01"}, format="json").status_code == 400


def test_dependencies_block_loops_and_notify_when_unblocked(project, manager, developer, client_for):
    lead, dev = client_for(manager), client_for(developer)
    api_task = new(lead, project, title="API")
    ui_task = new(lead, project, title="UI", assignee=developer.user.id)
    res = lead.patch(f"/api/issues/{ui_task['id']}/", {"blocked_by": [api_task["id"]]}, format="json")
    assert res.status_code == 200 and res.data["open_blockers"] == 1
    assert res.data["blocked_by_detail"][0]["key"] == api_task["key"]
    loop = lead.patch(f"/api/issues/{api_task['id']}/", {"blocked_by": [ui_task["id"]]}, format="json")
    assert loop.status_code == 400 and "loop" in str(loop.data)
    assert [i["id"] for i in dev.get("/api/issues/?blocked=1").data["results"]] == [ui_task["id"]]

    lead.patch(f"/api/issues/{api_task['id']}/", {"status": "done"}, format="json")
    assert "issue_unblocked" in verbs(developer.user)
    assert dev.get(f"/api/issues/{ui_task['id']}/").data["open_blockers"] == 0


def test_collaborators_edit_and_get_notified(project, manager, developer, department, client_for):
    helper = make_employee("helper@test.com", Role.DEVELOPER, department, "T060")
    project.members.add(helper.user)
    lead = client_for(manager)
    issue = new(lead, project, assignee=developer.user.id)

    # developers can't add other people, but can join themselves
    res = client_for(developer).patch(f"/api/issues/{issue['id']}/", {"collaborators": [helper.user.id]}, format="json")
    assert res.status_code == 403
    assert client_for(helper).patch(f"/api/issues/{issue['id']}/", {"title": "x"}, format="json").status_code == 403
    assert client_for(helper).post(f"/api/issues/{issue['id']}/collaborate/").status_code == 200
    assert client_for(helper).patch(f"/api/issues/{issue['id']}/", {"title": "Helped"}, format="json").status_code == 200
    assert "issue_updated" in verbs(developer.user)

    lead.patch(f"/api/issues/{issue['id']}/", {"status": "in_progress"}, format="json")
    assert "issue_status_changed" in verbs(helper.user)
    mine = client_for(helper).get("/api/issues/?mine=1").data["results"]
    assert [i["id"] for i in mine] == [issue["id"]]

    outsider = make_employee("out@test.com", Role.DEVELOPER, department, "T061")
    res = lead.patch(f"/api/issues/{issue['id']}/", {"collaborators": [outsider.user.id]}, format="json")
    assert res.status_code == 400


def test_reassign_priority_and_due_changes_notify(project, manager, developer, department, client_for):
    other = make_employee("dev2@test.com", Role.DEVELOPER, department, "T062")
    project.members.add(other.user)
    lead = client_for(manager)
    issue = new(lead, project, assignee=developer.user.id)
    lead.patch(f"/api/issues/{issue['id']}/", {"assignee": other.user.id}, format="json")
    assert "issue_assigned" in verbs(other.user)
    assert Notification.objects.filter(recipient=developer.user, verb="issue_reassigned", title__contains="reassigned").exists()
    lead.patch(f"/api/issues/{issue['id']}/", {"priority": 5, "due_date": "2026-12-24"}, format="json")
    assert Notification.objects.filter(recipient=other.user, verb="issue_updated", title__contains="priority").exists()
    actions = {a["action"] for a in lead.get(f"/api/issues/{issue['id']}/activity/").data}
    assert {"created", "assignee", "priority", "due date"} <= actions


def test_attachments_are_private_and_permissioned(project, manager, developer, department, client_for):
    dev = client_for(developer)
    issue = new(dev, project)
    png = SimpleUploadedFile("shot.png", b"\x89PNG fake", content_type="image/png")
    page = SimpleUploadedFile("evil.html", b"<script>alert(1)</script>", content_type="text/html")
    res = dev.post(f"/api/issues/{issue['id']}/attachments/", {"files": [png, page], "caption": "Login page"}, format="multipart")
    assert res.status_code == 201, res.data
    shot, html = res.data
    assert shot["kind"] == "image" and html["content_type"] == "application/octet-stream"

    from rest_framework.test import APIClient

    anon = APIClient()
    got = anon.get(shot["url"])  # signed link works without a session (for <img>)
    assert got.status_code == 200 and got["Content-Type"] == "image/png" and b"".join(got.streaming_content) == b"\x89PNG fake"
    assert "attachment" in anon.get(html["url"])["Content-Disposition"]  # never rendered inline
    assert anon.get(shot["url"][:-3] + "abc/").status_code == 404

    # someone who can't see the project can't use a link either
    stranger = make_employee("str@test.com", Role.DEVELOPER, department, "T063")
    from apps.projects.models import Attachment
    from apps.projects.serializers import file_token

    token = file_token(Attachment.objects.get(pk=shot["id"]), stranger.user)
    assert anon.get(f"/api/files/{token}/").status_code == 404

    peer = make_employee("peer@test.com", Role.DEVELOPER, department, "T064")
    project.members.add(peer.user)
    assert client_for(peer).delete(f"/api/attachments/{shot['id']}/").status_code == 403
    assert client_for(manager).patch(f"/api/attachments/{shot['id']}/", {"caption": "Broken button"}, format="json").data["caption"] == "Broken button"
    new_file = SimpleUploadedFile("shot2.png", b"\x89PNG two", content_type="image/png")
    res = dev.post(f"/api/attachments/{shot['id']}/replace/", {"file": new_file}, format="multipart")
    assert res.status_code == 200 and res.data["name"] == "shot2.png"
    assert dev.delete(f"/api/attachments/{shot['id']}/").status_code == 204


def test_attachment_size_limit(project, developer, client_for, settings):
    settings.ATTACHMENT_MAX_MB = 0
    issue = new(client_for(developer), project)
    big = SimpleUploadedFile("log.txt", b"x" * 10, content_type="text/plain")
    res = client_for(developer).post(f"/api/issues/{issue['id']}/attachments/", {"files": [big]}, format="multipart")
    assert res.status_code == 400 and "limit" in str(res.data)


def test_views_team_calendar_and_overdue(project, manager, developer, client_for):
    developer.manager = manager
    developer.save()
    lead = client_for(manager)
    late = new(lead, project, assignee=developer.user.id, due_date=(date.today() - timedelta(days=2)).isoformat())
    new(lead, project, assignee=manager.user.id, due_date="2026-12-20")
    team = lead.get("/api/issues/?team=1").data["results"]
    assert [i["id"] for i in team] == [late["id"]] and team[0]["is_overdue"] is True
    cal = lead.get("/api/issues/?due_date__gte=2026-12-01&due_date__lte=2026-12-31").data["results"]
    assert all(i["due_date"].startswith("2026-12") for i in cal)


def test_workload_scope_and_numbers(project, manager, developer, hr, client_for):
    from apps.timesheets.models import TimeEntry

    developer.manager = manager
    developer.save()
    lead = client_for(manager)
    done = new(lead, project, assignee=developer.user.id, estimate_hours="4")
    new(lead, project, assignee=developer.user.id, estimate_hours="2", due_date="2020-01-01")
    lead.patch(f"/api/issues/{done['id']}/", {"status": "done"}, format="json")
    TimeEntry.objects.create(user=developer.user, issue_id=done["id"], date=date.today(), minutes=300)

    data = lead.get("/api/workload/").data
    row = next(r for r in data["people"] if r["user"]["id"] == developer.user.id)
    assert (row["open"], row["overdue"], row["completed"]) == (1, 1, 1)
    assert (row["completed_estimate_hours"], row["completed_actual_hours"], row["open_estimate_hours"]) == (4.0, 5.0, 2.0)
    assert client_for(developer).get("/api/workload/").status_code == 403
    assert client_for(hr).get("/api/workload/").status_code == 403


def test_due_reminders(project, manager, developer, client_for):
    from django.core.management import call_command

    lead = client_for(manager)
    new(lead, project, assignee=developer.user.id, due_date=(date.today() + timedelta(days=1)).isoformat())
    new(lead, project, assignee=developer.user.id, due_date=(date.today() - timedelta(days=1)).isoformat())
    call_command("send_due_reminders")
    assert Notification.objects.filter(recipient=developer.user, verb="issue_due_soon", title__contains="due tomorrow").exists()
    assert Notification.objects.filter(recipient=developer.user, verb="issue_overdue").exists()
    assert Notification.objects.filter(recipient=manager.user, verb="issue_overdue").exists()  # reporter hears about overdue


def test_bug_type_cannot_be_switched(project, developer, client_for):
    c = client_for(developer)
    task = new(c, project)
    assert c.patch(f"/api/issues/{task['id']}/", {"type": "bug"}, format="json").status_code == 400
    assert Issue.objects.get(pk=task["id"]).type == "task"


def test_inline_types_must_match_their_content(project, developer, client_for):
    dev = client_for(developer)
    issue = new(dev, project)

    def up(name, data, ctype):
        return dev.post(f"/api/issues/{issue['id']}/attachments/", {"files": [SimpleUploadedFile(name, data, content_type=ctype)]}, format="multipart")

    assert up("x.png", b"<html><script>alert(1)</script>", "image/png").status_code == 400
    assert up("x.jpg", b"\x89PNG", "image/jpeg").status_code == 400
    assert up("x.webm", b"\x00\x00\x00\x18ftypmp42", "video/webm").status_code == 400
    assert up("x.pdf", b"<html>", "application/pdf").status_code == 400
    assert up("ok.jpg", b"\xff\xd8\xff\xe0JFIF", "image/jpeg").status_code == 201
    assert up("ok.pdf", b"%PDF-1.7\n", "application/pdf").status_code == 201
    assert up("ok.log", b"<html>just text</html>", "text/plain").status_code == 201  # served as text/plain + nosniff
