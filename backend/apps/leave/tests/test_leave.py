from datetime import date, timedelta

import pytest
from django.utils import timezone

from apps.leave.models import Holiday, LeaveRequest, LeaveType, working_days
from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db(transaction=True)


def next_monday():
    """First Monday of March next year: always in the future and never near a year boundary."""
    d = date(timezone.localdate().year + 1, 3, 1)
    return d + timedelta(days=(7 - d.weekday()) % 7)


@pytest.fixture
def team(manager, developer, hr):
    developer.manager = manager
    developer.save()
    return developer


def casual():
    # Transactional tests flush the DB, so don't rely on the data migration's rows.
    return LeaveType.objects.get_or_create(code="CL", defaults={"name": "Casual leave", "annual_quota": 12})[0]


def ask(client, start, end, **extra):
    return client.post("/api/leave/requests/", {"leave_type": casual().id, "start_date": str(start), "end_date": str(end), **extra}, format="json")


def test_working_days_skip_weekends_and_holidays():
    mon = date(2026, 12, 21)
    assert working_days(mon, mon + timedelta(days=6)) == 5
    Holiday.objects.create(date=date(2026, 12, 25), name="Christmas")
    assert working_days(mon, mon + timedelta(days=6)) == 4
    assert working_days(mon, mon, half_day=True) == 0.5


def test_request_notifies_manager_who_approves(team, manager, client_for):
    mon = next_monday()
    res = ask(client_for(team), mon, mon + timedelta(days=1), reason="Family trip")
    assert res.status_code == 201, res.data
    assert res.data["days"] == "2.0"
    assert Notification.objects.filter(recipient=manager.user, verb="leave_requested").exists()

    approvals = client_for(manager).get("/api/leave/requests/?scope=approvals").data["results"]
    assert [r["id"] for r in approvals] == [res.data["id"]]
    ok = client_for(manager).post(f"/api/leave/requests/{res.data['id']}/approve/", {"note": "Enjoy"}, format="json")
    assert ok.status_code == 200 and ok.data["status"] == "approved"
    assert Notification.objects.filter(recipient=team.user, verb="leave_decided").exists()

    bal = {b["code"]: b for b in client_for(team).get(f"/api/leave/balances/?year={mon.year}").data["balances"]}
    assert bal["CL"]["used"] == 2 and bal["CL"]["remaining"] == 10


def test_developer_cannot_approve_and_hr_can(team, manager, hr, client_for, department):
    from conftest import make_employee
    from apps.accounts.models import Role

    other_dev = make_employee("other@test.com", Role.DEVELOPER, department, "T050")
    mon = next_monday()
    req = ask(client_for(team), mon, mon).data
    assert client_for(other_dev).post(f"/api/leave/requests/{req['id']}/approve/").status_code == 404  # can't even see it
    # HR can step in, but it's an exceptional decision: the request belongs with the manager, so say why.
    assert client_for(hr).post(f"/api/leave/requests/{req['id']}/approve/").status_code == 400
    ok = client_for(hr).post(f"/api/leave/requests/{req['id']}/approve/", {"note": "Manager on a flight"}, format="json")
    assert ok.status_code == 200 and ok.data["override"] is True


def test_overlap_and_balance_are_enforced(team, client_for):
    mon = next_monday()
    c = client_for(team)
    assert ask(c, mon, mon).status_code == 201
    assert ask(c, mon, mon + timedelta(days=2)).status_code == 400  # overlaps
    later = mon + timedelta(days=14)
    res = ask(c, later, later + timedelta(days=20))  # 15 working days > 11 left: allowed, but only HR can approve
    assert res.status_code == 201 and [e["code"] for e in res.data["exceptions"]] == ["balance"]


def test_who_is_off_hides_reason(team, manager, client_for):
    mon = next_monday()
    req = ask(client_for(team), mon, mon, reason="Private").data
    client_for(manager).post(f"/api/leave/requests/{req['id']}/approve/")
    data = client_for(manager).get(f"/api/leave/who-is-off/?from={mon}&to={mon}").data
    assert len(data["leaves"]) == 1 and "reason" not in data["leaves"][0]


def test_only_hr_manages_leave_types(developer, hr, client_for):
    body = {"name": "Comp off", "code": "CO", "annual_quota": 5}
    assert client_for(developer).post("/api/leave/types/", body, format="json").status_code == 403
    assert client_for(hr).post("/api/leave/types/", body, format="json").status_code == 201
    assert LeaveRequest.objects.count() == 0
