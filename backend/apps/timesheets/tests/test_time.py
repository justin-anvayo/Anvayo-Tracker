from datetime import timedelta

import pytest
from django.utils import timezone

from apps.notifications.models import Notification
from apps.projects.models import Issue, Project
from apps.timesheets.models import week_start

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture
def setup(manager, developer):
    developer.manager = manager
    developer.save()
    p = Project.objects.create(key="WEB", name="Web")
    p.members.add(developer.user)
    return Issue.objects.create(project=p, title="Build it")


def log(client, issue, minutes=90, day=None):
    day = day or timezone.localdate()
    return client.post("/api/time/entries/", {"issue": issue.id, "date": str(day), "minutes": minutes, "description": "work"}, format="json")


def test_log_submit_lock_approve(setup, manager, developer, client_for):
    dev = client_for(developer)
    assert log(dev, setup).status_code == 201
    assert dev.get(f"/api/issues/{setup.id}/").data["time_spent"] == 90

    ws = week_start(timezone.localdate())
    assert dev.post("/api/time/week/submit/", {"week_start": str(ws)}, format="json").status_code == 200
    assert Notification.objects.filter(recipient=manager.user, verb="timesheet_submitted").exists()
    assert log(dev, setup).status_code == 400  # week locked

    sheets = client_for(manager).get("/api/time/timesheets/?scope=approvals").data["results"]
    assert len(sheets) == 1 and sheets[0]["total_minutes"] == 90
    assert client_for(manager).post(f"/api/time/timesheets/{sheets[0]['id']}/approve/").status_code == 200
    assert Notification.objects.filter(recipient=developer.user, verb="timesheet_approved").exists()


def test_peer_cannot_see_or_approve(setup, developer, department, client_for):
    from conftest import make_employee
    from apps.accounts.models import Role

    peer = make_employee("peer@test.com", Role.DEVELOPER, department, "T060")
    log(client_for(developer), setup)
    assert client_for(peer).get(f"/api/time/week/?user={developer.user.id}").status_code == 403
    client_for(developer).post("/api/time/week/submit/", {}, format="json")
    assert client_for(peer).get("/api/time/timesheets/?scope=approvals").data["results"] == []


def test_validation(setup, developer, client_for):
    dev = client_for(developer)
    assert log(dev, setup, day=timezone.localdate() + timedelta(days=1)).status_code == 400  # future
    assert log(dev, setup, minutes=0).status_code == 400
    other = Project.objects.create(key="SEC", name="Secret")
    hidden = Issue.objects.create(project=other, title="x")
    assert log(dev, hidden).status_code == 400  # not a member
