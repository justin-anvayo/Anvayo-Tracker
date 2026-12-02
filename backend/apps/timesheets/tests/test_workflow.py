"""Timesheet review workflow: history, comments, return for correction, audited admin corrections, reminders."""
from datetime import timedelta

import pytest
from django.utils import timezone

from apps.accounts.models import Role
from apps.leave.models import Holiday, LeaveRequest, LeaveType
from apps.notifications.models import Notification
from apps.projects.models import Issue, Project
from apps.timesheets.models import TimeEntry, Timesheet, TimesheetEvent, week_start
from apps.timesheets.services import remind_missing, remind_pending_approvals
from conftest import make_employee

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def setup(manager, developer):
    developer.manager = manager
    developer.save()
    p = Project.objects.create(key="WEB", name="Web")
    p.members.add(developer.user)
    return Issue.objects.create(project=p, title="Build it")


@pytest.fixture
def admin(department):
    return make_employee("admin@test.com", Role.SUPER_ADMIN, department, "T095")


LAST_WEEK = lambda: week_start(timezone.localdate()) - timedelta(days=7)  # noqa: E731


def submitted_week(developer, issue, minutes=(120, 60)):
    start = LAST_WEEK()
    for i, m in enumerate(minutes):
        TimeEntry.objects.create(user=developer.user, issue=issue, date=start + timedelta(days=i), minutes=m, description="work")
    return start


def verbs(user):
    return list(Notification.objects.filter(recipient=user).values_list("verb", flat=True))


def test_return_needs_a_reason_and_everything_is_in_the_history(setup, manager, developer, client_for):
    dev, mgr = client_for(developer), client_for(manager)
    start = submitted_week(developer, setup)
    assert dev.post("/api/time/week/submit/", {"week_start": str(start)}, format="json").status_code == 200
    sheet = Timesheet.objects.get(user=developer.user, week_start=start)
    assert mgr.post(f"/api/time/timesheets/{sheet.id}/reject/").status_code == 400
    assert mgr.post(f"/api/time/timesheets/{sheet.id}/reject/", {"note": "Tuesday is missing"}, format="json").status_code == 200
    # Returned: the employee can edit again.
    assert dev.post("/api/time/entries/", {"issue": setup.id, "date": str(start + timedelta(days=1)), "minutes": 30, "description": "x"}, format="json").status_code == 201
    dev.post("/api/time/week/submit/", {"week_start": str(start)}, format="json")
    mgr.post(f"/api/time/timesheets/{sheet.id}/approve/", {"note": "Thanks"}, format="json")
    actions = list(TimesheetEvent.objects.filter(timesheet=sheet).values_list("action", flat=True))
    assert actions == ["submitted", "returned", "submitted", "approved"]

    week = dev.get(f"/api/time/week/?start={start}").data
    assert [e["action"] for e in week["events"]] == actions and week["events"][1]["text"] == "Tuesday is missing"
    # Approved = locked for normal editing.
    assert dev.post("/api/time/entries/", {"issue": setup.id, "date": str(start), "minutes": 30, "description": "x"}, format="json").status_code == 400
    entry = TimeEntry.objects.filter(user=developer.user).first()
    assert dev.delete(f"/api/time/entries/{entry.id}/").status_code == 400


def test_comments_between_employee_and_manager(setup, manager, developer, department, client_for):
    start = submitted_week(developer, setup)
    client_for(developer).post("/api/time/week/submit/", {"week_start": str(start)}, format="json")
    sheet = Timesheet.objects.get(user=developer.user)
    res = client_for(manager).post(f"/api/time/timesheets/{sheet.id}/comments/", {"body": "Was Monday billable?"}, format="json")
    assert res.status_code == 201
    assert "timesheet_comment" in verbs(developer.user)
    client_for(developer).post(f"/api/time/timesheets/{sheet.id}/comments/", {"body": "Yes, client work"}, format="json")
    assert "timesheet_comment" in verbs(manager.user)
    other = make_employee("x@test.com", Role.DEVELOPER, department, "T096")
    assert client_for(other).post(f"/api/time/timesheets/{sheet.id}/comments/", {"body": "hi"}, format="json").status_code == 404


def test_admin_correction_is_audited_and_all_or_nothing(setup, manager, developer, admin, client_for):
    start = submitted_week(developer, setup)
    client_for(developer).post("/api/time/week/submit/", {"week_start": str(start)}, format="json")
    sheet = Timesheet.objects.get(user=developer.user)
    client_for(manager).post(f"/api/time/timesheets/{sheet.id}/approve/")
    e1, e2 = TimeEntry.objects.filter(user=developer.user).order_by("date")
    url = f"/api/time/timesheets/{sheet.id}/correct/"
    body = {"reason": "Client asked to move 30 min to non-billable", "changes": [
        {"op": "change", "id": e1.id, "minutes": 90, "billable": False},
        {"op": "delete", "id": e2.id},
        {"op": "add", "date": str(start + timedelta(days=2)), "minutes": 45, "description": "Support call"},
    ]}
    assert client_for(manager).post(url, body, format="json").status_code == 403  # managers can't
    me = make_employee("self@test.com", Role.SUPER_ADMIN, developer.department, "T097")
    own = Timesheet.objects.create(user=me.user, week_start=start, status="approved")
    assert client_for(me).post(f"/api/time/timesheets/{own.id}/correct/", body, format="json").status_code == 403  # not their own

    bad = {**body, "changes": [*body["changes"], {"op": "add", "date": str(start + timedelta(days=9)), "minutes": 10, "description": "x"}]}
    assert client_for(admin).post(url, bad, format="json").status_code == 400
    assert TimeEntry.objects.filter(user=developer.user).count() == 2  # nothing applied

    res = client_for(admin).post(url, body, format="json")
    assert res.status_code == 200, res.data
    sheet.refresh_from_db()
    assert sheet.status == "approved"  # stays approved and locked
    e1.refresh_from_db()
    assert e1.minutes == 90 and not e1.billable and not TimeEntry.objects.filter(pk=e2.id).exists()
    event = TimesheetEvent.objects.get(timesheet=sheet, action="corrected")
    assert event.text.startswith("Client asked") and [c["op"] for c in event.changes] == ["change", "delete", "add"]
    assert event.changes[0]["before"]["minutes"] == 120 and event.changes[0]["after"]["minutes"] == 90
    assert "timesheet_corrected" in verbs(developer.user) and "timesheet_corrected" in verbs(manager.user)
    with pytest.raises(ValueError):
        event.save()  # the history can't be edited


def test_admin_reopens_an_approved_week(setup, manager, developer, admin, client_for):
    start = submitted_week(developer, setup)
    client_for(developer).post("/api/time/week/submit/", {"week_start": str(start)}, format="json")
    sheet = Timesheet.objects.get(user=developer.user)
    client_for(manager).post(f"/api/time/timesheets/{sheet.id}/approve/")
    assert client_for(admin).post(f"/api/time/timesheets/{sheet.id}/reopen/", {}, format="json").status_code == 400
    res = client_for(admin).post(f"/api/time/timesheets/{sheet.id}/reopen/", {"reason": "Payroll found a missing day"}, format="json")
    assert res.status_code == 200 and res.data["status"] == "rejected"
    assert client_for(developer).get(f"/api/time/week/?start={start}").data["can_edit"] is True
    assert "timesheet_corrected" in verbs(manager.user)


def test_week_shows_days_off_and_expected_hours(setup, developer, client_for):
    start = week_start(timezone.localdate()) + timedelta(days=14)
    Holiday.objects.create(date=start, name="Founders' day")
    lt = LeaveType.objects.create(name="Casual", code="CL", annual_quota=12)
    LeaveRequest.objects.create(user=developer.user, leave_type=lt, start_date=start + timedelta(days=1), end_date=start + timedelta(days=1),
                                half_day=True, half_day_part="first", days=0.5, status="approved")
    week = client_for(developer).get(f"/api/time/week/?start={start}").data
    days = {d["date"]: d for d in week["days"]}
    assert days[str(start)]["off"] == "Founders' day"
    assert days[str(start + timedelta(days=1))]["off_fraction"] == 0.5
    assert days[str(start + timedelta(days=5))]["off"] == "Weekend"
    assert week["expected_minutes"] == int(3.5 * 8 * 60)


def test_missing_timesheet_reminders(setup, manager, developer, department, client_for):
    on_leave = make_employee("away@test.com", Role.DEVELOPER, department, "T098", manager=manager)
    done = make_employee("done@test.com", Role.DEVELOPER, department, "T099", manager=manager)
    start = LAST_WEEK()
    lt = LeaveType.objects.create(name="Casual", code="CL", annual_quota=12)
    LeaveRequest.objects.create(user=on_leave.user, leave_type=lt, start_date=start, end_date=start + timedelta(days=6), days=5, status="approved")
    Timesheet.objects.create(user=done.user, week_start=start, status="submitted")
    remind_missing()
    assert "timesheet_missing" in verbs(developer.user)
    assert "timesheet_missing" not in verbs(on_leave.user) and "timesheet_missing" not in verbs(done.user)
    team = Notification.objects.get(recipient=manager.user, verb="timesheet_missing_team")
    assert developer.user.full_name in team.message and on_leave.user.full_name not in team.message


def test_pending_approval_reminders(setup, manager, developer, client_for):
    lt = LeaveType.objects.create(name="Casual", code="CL", annual_quota=12)
    d = timezone.localdate() + timedelta(days=30)
    req = LeaveRequest.objects.create(user=developer.user, leave_type=lt, start_date=d, end_date=d, days=1)
    LeaveRequest.objects.filter(pk=req.pk).update(created_at=timezone.now() - timedelta(days=2))
    Timesheet.objects.create(user=developer.user, week_start=LAST_WEEK(), status="submitted", submitted_at=timezone.now() - timedelta(days=2))
    assert remind_pending_approvals() == 2
    assert set(verbs(manager.user)) == {"leave_pending_reminder", "timesheet_pending_reminder"}
    assert verbs(developer.user) == []
