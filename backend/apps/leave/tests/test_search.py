"""Search and filters on leave lists narrow what a person can already see; they never widen it."""
from datetime import date

import pytest

from apps.accounts.models import Role
from apps.employees.models import Department
from conftest import make_employee

from .test_policies import ltype

pytestmark = pytest.mark.django_db


def leave(emp, start, end, reason="", t=None):
    from apps.leave.models import LeaveRequest
    return LeaveRequest.objects.create(user=emp.user, leave_type=t or ltype(), start_date=start, end_date=end, days=1, reason=reason)


@pytest.fixture
def people(manager, developer, department):
    developer.manager = manager
    developer.save()
    design = Department.objects.create(name="Design")
    other = make_employee("ria@test.com", Role.DEVELOPER, design, "T010", manager=manager)
    outsider = make_employee("zed@test.com", Role.DEVELOPER, design, "T011")  # not the manager's report
    leave(developer, date(2026, 12, 21), date(2026, 12, 23), reason="Family wedding")
    leave(other, date(2027, 1, 4), date(2027, 1, 4), reason="Dentist", t=ltype(code="SL", name="Sick leave"))
    leave(outsider, date(2026, 12, 22), date(2026, 12, 22), reason="Family visit")
    return developer, other, outsider, design


def names(res):
    assert res.status_code == 200, res.data
    return sorted(r["user_detail"]["full_name"] for r in res.data["results"])


def test_team_search_and_filters(people, manager, client_for):
    developer, other, outsider, design = people
    c = client_for(manager)
    assert names(c.get("/api/leave/requests/?scope=team")) == ["Dev Test", "Ria Test"]
    assert names(c.get("/api/leave/requests/?scope=team&search=wedding")) == ["Dev Test"]
    assert names(c.get("/api/leave/requests/?scope=team&search=T010")) == ["Ria Test"]          # employee ID
    assert names(c.get("/api/leave/requests/?scope=team&search=sick")) == ["Ria Test"]          # leave type
    assert names(c.get(f"/api/leave/requests/?scope=team&department={design.id}")) == ["Ria Test"]
    # Overlap with a date range: 22 Dec falls inside the developer's 21–23 Dec leave.
    assert names(c.get("/api/leave/requests/?scope=team&from=2026-12-22&to=2026-12-22")) == ["Dev Test"]
    assert names(c.get("/api/leave/requests/?scope=team&from=2027-01-01")) == ["Ria Test"]
    assert c.get("/api/leave/requests/?scope=team&from=tomorrow").status_code == 400


def test_filters_never_widen_what_you_see(people, manager, developer, client_for):
    _, _, outsider, design = people
    c = client_for(manager)
    # The outsider isn't the manager's report: no filter brings their "Family visit" into view.
    assert names(c.get("/api/leave/requests/?scope=team&search=visit")) == []
    assert names(c.get(f"/api/leave/requests/?scope=team&user={outsider.user.id}")) == []
    # A developer's own list stays their own.
    assert names(client_for(developer).get(f"/api/leave/requests/?scope=mine&user={outsider.user.id}")) == []
