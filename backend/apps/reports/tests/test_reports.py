"""Reports: who can open which, row scoping, filters, CSV export and the Super Admin overview."""
from datetime import timedelta

import pytest
from django.utils import timezone

from apps.accounts.models import Role
from apps.employees.models import Department
from apps.leave.models import LeaveRequest, LeaveType
from apps.projects.models import Bug, Issue, Project
from apps.reports.tables import REGISTRY
from apps.timesheets.models import TimeEntry, Timesheet, week_start
from conftest import make_employee

pytestmark = pytest.mark.django_db


@pytest.fixture
def admin(department):
    return make_employee("admin@test.com", Role.SUPER_ADMIN, department, "T080")


@pytest.fixture
def qa(department):
    return make_employee("qa@test.com", Role.QA, department, "T081")


@pytest.fixture
def world(admin, manager, developer, qa, hr, department):
    """A small company: one project with done, open and overdue tasks, bugs, time and leave."""
    today = timezone.localdate()
    developer.manager = manager
    developer.save()
    p = Project.objects.create(key="WEB", name="Web", start_date=today - timedelta(days=60), target_date=today - timedelta(days=5))
    p.members.add(developer.user, manager.user, qa.user)
    done = Issue.objects.create(project=p, title="Shipped", assignee=developer.user, due_date=today, status="done")
    Issue.objects.filter(pk=done.pk).update(resolved_at=timezone.now())
    Issue.objects.create(project=p, title="=HYPERLINK(\"http://evil\")", assignee=developer.user, due_date=today - timedelta(days=3))
    Issue.objects.create(project=p, title="Review me", assignee=developer.user, status="in_review")
    bug_issue = Issue.objects.create(project=p, title="Crash", type="bug", assignee=developer.user, reporter=qa.user)
    Bug.objects.create(issue=bug_issue, severity="critical", status="under_qa", qa_owner=qa.user)
    TimeEntry.objects.create(user=developer.user, project=p, issue=done, date=today, minutes=120, description="dev")
    TimeEntry.objects.create(user=manager.user, project=p, date=today, minutes=60, description="mgr", billable=False)
    lt = LeaveType.objects.update_or_create(code="CL", defaults={"name": "Casual", "annual_quota": 12})[0]
    LeaveRequest.objects.create(user=developer.user, leave_type=lt, start_date=today, end_date=today, days=1, status="approved")
    LeaveRequest.objects.create(user=hr.user, leave_type=lt, start_date=today + timedelta(days=9), end_date=today + timedelta(days=9), days=1)
    Timesheet.objects.create(user=developer.user, week_start=week_start(today) - timedelta(days=7), status="submitted")
    return p


def get(client, name, **params):
    return client.get(f"/api/reports/{name}/", params)


def test_role_report_access(admin, manager, hr, developer, qa, client_for):
    assert client_for(admin).get("/api/reports/").data["reports"] == list(REGISTRY)
    assert client_for(hr).get("/api/reports/").data["reports"] == ["employees", "joiners_leavers", "departments", "time", "leave"]
    assert client_for(manager).get("/api/reports/").data["reports"] == ["employees", "tasks", "workload", "qa", "bugs", "projects", "time", "leave"]
    assert client_for(qa).get("/api/reports/").data["reports"] == ["qa", "bugs", "time"]
    assert client_for(developer).get("/api/reports/").data["reports"] == ["time"]
    catalog = client_for(developer).get("/api/reports/").data["catalog"]
    assert catalog[0]["key"] == "time" and "date" in catalog[0]["filters"]
    for name in ("employees", "tasks", "leave", "departments"):
        assert get(client_for(developer), name).status_code == 403
    assert get(client_for(manager), "departments").status_code == 403
    assert get(client_for(admin), "nope").status_code == 404


def test_every_report_runs_and_exports(world, admin, client_for):
    c = client_for(admin)
    for name, rep in REGISTRY.items():
        res = get(c, name)
        assert res.status_code == 200, (name, res.data)
        assert res.data["summary"] and res.data["columns"], name
        for o in rep.options:  # every option value works
            for value, _ in o["choices"]:
                assert get(c, name, **{o["key"]: value}).status_code == 200, (name, o["key"], value)
        csv = c.get(f"/api/reports/{name}/", {"export": "csv"})
        assert csv.status_code == 200 and csv["Content-Type"].startswith("text/csv"), name
        body = b"".join(csv.streaming_content).decode("utf-8-sig")
        assert body.splitlines()[0].split(",")[0] == res.data["columns"][0]["label"].replace(" (h)", ""), name


def test_csv_neutralises_formulas_and_uses_hours(world, admin, client_for):
    res = client_for(admin).get("/api/reports/tasks/", {"show": "open", "export": "csv"})
    body = b"".join(res.streaming_content).decode("utf-8-sig")
    assert "'=HYPERLINK" in body and '"=HYPERLINK' not in body.replace("\"'=", "")
    time_csv = b"".join(client_for(admin).get("/api/reports/time/", {"export": "csv"}).streaming_content).decode("utf-8-sig")
    assert "Logged (h)" in time_csv.splitlines()[0] and ",2.0," in time_csv


def test_numbers(world, admin, developer, client_for):
    c = client_for(admin)
    tiles = lambda res: {t["label"]: t["value"] for t in res.data["summary"]}  # noqa: E731
    t = tiles(get(c, "tasks"))
    assert t["Completed"] == 1 and t["Completed on time"] == 100 and t["Overdue now"] == 1 and t["Open now"] == 2
    projects = get(c, "projects", status="all").data["rows"]
    assert projects[0]["schedule"] == "Delayed" and projects[0]["days_late"] == 5 and projects[0]["progress"] == 33
    b = tiles(get(c, "bugs"))
    assert b["Reported"] == 1 and b["Critical open"] == 1
    assert tiles(get(c, "qa"))["Waiting for QA now"] == 1
    leave = tiles(get(c, "leave"))
    assert leave["Away today"] == 1 and leave["Pending"] == 1
    wl = {r["name"]: r for r in get(c, "workload").data["rows"]}
    assert wl[developer.user.full_name]["overdue"] == 1 and wl[developer.user.full_name]["in_review"] == 1
    dev_row = next(r for r in get(c, "time").data["rows"] if r["logged"] == 120)
    assert dev_row["pending"] == 1  # last week's timesheet is waiting


def test_scoping_and_filters_never_widen(world, manager, developer, hr, qa, client_for):
    # A developer's time report only holds their own time, even when asking for someone else.
    dev = client_for(developer)
    assert [r["logged"] for r in get(dev, "time").data["rows"]] == [120]
    assert get(dev, "time", user=manager.user.pk).data["rows"] == []
    entries = get(dev, "time", group="entry").data["rows"]
    assert {r["name"] for r in entries} == {developer.user.full_name}

    # A manager's employee and leave reports hold their direct reports only.
    m = client_for(manager)
    assert [r["name"] for r in get(m, "employees").data["rows"]] == [developer.user.full_name]
    assert {r["name"] for r in get(m, "leave").data["rows"]} == {developer.user.full_name}
    assert get(m, "leave", user=hr.user.pk).data["rows"] == []

    # A QA engineer only sees their own QA numbers.
    other_qa = make_employee("qa2@test.com", Role.QA, developer.department, "T082")
    rows = get(client_for(qa), "qa").data["rows"]
    assert [r["name"] for r in rows] == [qa.user.full_name]
    assert get(client_for(other_qa), "qa").data["rows"][0]["reported"] == 0

    # Projects someone can't see stay out of their task reports.
    hidden = Project.objects.create(key="HID", name="Hidden")
    Issue.objects.create(project=hidden, title="secret", assignee=hr.user)
    assert get(m, "tasks", show="open", project=hidden.pk).data["rows"] == []


def test_filters_and_validation(world, admin, developer, client_for, department):
    c = client_for(admin)
    other = Department.objects.create(name="Sales")
    assert get(c, "employees", department=other.pk).data["rows"] == []
    assert len(get(c, "employees", department=department.pk).data["rows"]) == 5
    assert get(c, "tasks", **{"from": "2020-01-01", "to": "2024-01-01"}).status_code == 400  # over two years
    assert get(c, "tasks", **{"from": "2025-02-01", "to": "2025-01-01"}).status_code == 400
    assert get(c, "tasks", show="everything").status_code == 400
    assert get(c, "tasks", project="abc").status_code == 400
    joiners = get(c, "joiners_leavers").data
    assert {r["event"] for r in joiners["rows"]} <= {"Joined", "Resigned", "Left", "Leaving"}


def test_company_overview_is_for_super_admins_and_hr(world, admin, hr, manager, qa, client_for):
    assert client_for(hr).get("/api/reports/overview/").status_code == 200
    assert client_for(qa).get("/api/reports/overview/").status_code == 403
    assert client_for(manager).get("/api/reports/overview/").status_code == 403
    res = client_for(admin).get("/api/reports/overview/", {"days": "30"})
    assert res.status_code == 200
    d = res.data
    assert d["employees"]["total"] == 5 and d["employees"]["on_leave_today"] == 1
    assert d["projects"]["delayed"] == 1 and d["projects"]["attention"][0]["key"] == "WEB"
    assert d["tasks"]["total"] == 3 and d["tasks"]["in_review"] == 1 and d["tasks"]["overdue"] == 1 and d["tasks"]["completed"] == 1
    assert d["qa"]["critical"] == 1 and d["qa"]["waiting_qa"] == 1
    lt = d["leave_time"]
    assert lt["leave_pending"] == 1 and lt["away_count"] == 1 and lt["timesheets_pending"] == 1
    assert len(d["trend"]) == 12
    assert client_for(admin).get("/api/reports/overview/", {"days": "2"}).status_code == 400
