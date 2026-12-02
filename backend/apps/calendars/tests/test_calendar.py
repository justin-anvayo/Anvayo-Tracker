from datetime import date

import pytest
from rest_framework.test import APIClient

from apps.leave.models import Holiday, LeaveRequest, LeaveType
from apps.projects.models import Issue, Project

pytestmark = pytest.mark.django_db

D = date(2027, 3, 10)


@pytest.fixture
def data(manager, developer):
    mine = Project.objects.create(key="WEB", name="Web")
    mine.members.add(developer.user)
    secret = Project.objects.create(key="SEC", name="Secret")
    Issue.objects.create(project=mine, title="Visible", due_date=D, assignee=developer.user)
    Issue.objects.create(project=secret, title="Hidden", due_date=D)
    lt = LeaveType.objects.create(name="Casual", code="CX", annual_quota=12)
    LeaveRequest.objects.create(user=manager.user, leave_type=lt, start_date=D, end_date=D, days=1, status="approved")
    LeaveRequest.objects.create(user=manager.user, leave_type=lt, start_date=D, end_date=D, days=1, status="pending")
    Holiday.objects.create(date=D, name="Founders Day")


def test_events_respect_visibility(data, developer, client_for):
    events = client_for(developer).get("/api/calendar/events/?from=2027-03-01&to=2027-03-31").data
    titles = {e["title"] for e in events}
    assert "Visible" in titles and "Hidden" not in titles
    assert sum(e["kind"] == "leave" for e in events) == 1  # someone else's pending leave stays private
    assert "Founders Day" in titles


def test_range_is_limited(developer, client_for):
    assert client_for(developer).get("/api/calendar/events/?from=2027-01-01&to=2027-06-01").status_code == 400


def test_ical_feed_and_reset(data, developer, client_for):
    url = client_for(developer).get("/api/calendar/feed/").data["url"]
    path = url.split("testserver")[1]
    res = APIClient().get(path)  # no login: token is the credential
    assert res.status_code == 200 and b"BEGIN:VCALENDAR" in res.content
    assert b"Hidden" not in res.content and b"Visible" in res.content
    client_for(developer).post("/api/calendar/feed/")
    assert APIClient().get(path).status_code == 404  # old link revoked
