"""Leave policies: half days, weekends, carry-forward, documents, exceptions, routing, cancellations."""
from datetime import date, timedelta
from decimal import Decimal

import pytest
from django.core.files.uploadedfile import SimpleUploadedFile
from django.utils import timezone

from apps.accounts.models import Role
from apps.leave.models import Holiday, LeavePolicy, LeaveRequest, LeaveType, working_days
from apps.leave.services import balances
from apps.notifications.models import Notification
from conftest import make_employee

pytestmark = pytest.mark.django_db(transaction=True)


@pytest.fixture(autouse=True)
def private_media(settings, tmp_path):
    settings.PRIVATE_MEDIA_ROOT = tmp_path / "private"


def monday(weeks_ahead=8):
    t = timezone.localdate()
    d = t + timedelta(days=7 * weeks_ahead)
    d -= timedelta(days=d.weekday())
    if d.year != (d + timedelta(days=13)).year:  # keep test ranges inside one year
        d += timedelta(days=21)
    return d


@pytest.fixture
def team(manager, developer, hr):
    developer.manager = manager
    developer.save()
    return developer


@pytest.fixture
def admin(department):
    return make_employee("admin@test.com", Role.SUPER_ADMIN, department, "T090")


def ltype(**kw):
    defaults = {"name": "Casual leave", "annual_quota": 12}
    defaults.update(kw)
    code = kw.pop("code", "CL")
    return LeaveType.objects.update_or_create(code=code, defaults=defaults)[0]


def ask(client, start, end=None, t=None, fmt="json", **extra):
    t = t or ltype()
    return client.post("/api/leave/requests/", {"leave_type": t.id, "start_date": str(start), "end_date": str(end or start), **extra}, format=fmt)


def verbs_for(user):
    return list(Notification.objects.filter(recipient=user).values_list("verb", flat=True))


# ---------------------------------------------------------------- half days and weekends


def test_morning_and_afternoon_halves_of_one_day(team, client_for):
    c, d = client_for(team), monday()
    assert ask(c, d, half_day=True).status_code == 400  # which half?
    first = ask(c, d, half_day=True, half_day_part="first")
    assert first.status_code == 201 and first.data["days"] == "0.5"
    assert ask(c, d, half_day=True, half_day_part="first").status_code == 400  # same half again
    assert ask(c, d, half_day=True, half_day_part="second").status_code == 201
    assert ask(c, d + timedelta(days=1), half_day=True, half_day_part="second").status_code == 201
    assert ask(c, d + timedelta(days=1)).status_code == 400  # full day over a half day


def test_half_day_rules(team, hr, client_for):
    c, d = client_for(team), monday()
    no_half = ltype(code="EL", name="Earned leave", allow_half_day=False)
    res = ask(c, d, t=no_half, half_day=True, half_day_part="first")
    assert res.status_code == 400 and "half day" in str(res.data["half_day"])
    assert client_for(hr).patch("/api/leave/policy/", {"half_day_enabled": False}, format="json").status_code == 200
    assert ask(c, d, half_day=True, half_day_part="first").status_code == 400


def test_weekend_rules_and_calendar_day_types(team, hr, client_for):
    mon = date(2027, 3, 1)
    assert working_days(mon, mon + timedelta(days=6)) == 5
    assert client_for(team).patch("/api/leave/policy/", {"weekend_days": [4, 5]}, format="json").status_code == 403
    assert client_for(hr).patch("/api/leave/policy/", {"weekend_days": [4, 5]}, format="json").status_code == 200  # Fri + Sat off
    assert working_days(mon + timedelta(days=3), mon + timedelta(days=6)) == 2  # Thu, Sun
    Holiday.objects.create(date=mon, name="Founders' day")
    maternity = ltype(code="ML", name="Maternity", annual_quota=180, counts_non_working_days=True)
    assert working_days(mon, mon + timedelta(days=6), leave_type=maternity) == 7


def test_carry_forward_is_capped(team):
    t = ltype(carry_forward_max=5)
    year = timezone.localdate().year
    team.join_date = date(year - 2, 1, 1)
    team.save()
    LeaveRequest.objects.create(user=team.user, leave_type=t, start_date=date(year - 2, 6, 1), end_date=date(year - 2, 6, 1),
                                days=Decimal(2), status="approved")  # 10 left → carry 5
    LeaveRequest.objects.create(user=team.user, leave_type=t, start_date=date(year - 1, 6, 1), end_date=date(year - 1, 6, 10),
                                days=Decimal(15), status="approved")  # 12 + 5 − 15 = 2 left → carry 2
    b = next(x for x in balances(team.user, year) if x["code"] == "CL")
    assert b["carried_forward"] == 2 and b["entitled"] == 14 and b["remaining"] == 14
    prev = next(x for x in balances(team.user, year - 1) if x["code"] == "CL")
    assert prev["carried_forward"] == 5 and prev["remaining"] == 2


# ---------------------------------------------------------------- documents


def test_documents_required_and_private(team, manager, department, client_for):
    sick = ltype(code="SL", name="Sick leave", document_required_over=Decimal(2), reason_required=True)
    c, d = client_for(team), monday()
    res = ask(c, d, d + timedelta(days=2), t=sick, reason="Flu")
    assert res.status_code == 400 and "document" in str(res.data["documents"])
    assert ask(c, d, d + timedelta(days=2), t=sick).status_code == 400  # reason required too

    note = SimpleUploadedFile("certificate.pdf", b"%PDF-1.4 test", content_type="application/pdf")
    res = ask(c, d, d + timedelta(days=2), t=sick, fmt="multipart", reason="Flu", documents=[note])
    assert res.status_code == 201, res.data
    url = res.data["documents"][0]["url"]
    assert c.get(url).status_code == 200

    # The manager can open it through their own link; another developer can't see the request at all.
    mine = client_for(manager).get(f"/api/leave/requests/{res.data['id']}/").data["documents"][0]["url"]
    assert client_for(manager).get(mine).status_code == 200
    other = make_employee("other@test.com", Role.DEVELOPER, department, "T091")
    assert client_for(other).get(f"/api/leave/requests/{res.data['id']}/").status_code == 404
    from apps.leave.models import LeaveDocument
    from apps.leave.serializers import document_token
    from django.urls import reverse
    forged = reverse("leave-document-file", args=[document_token(LeaveDocument.objects.get(), other.user)])
    assert client_for(other).get(forged).status_code == 404

    # A certificate can follow later.
    one_day = ask(c, d + timedelta(days=7), t=sick, reason="Migraine").data
    more = c.post(f"/api/leave/requests/{one_day['id']}/documents/", {"documents": [SimpleUploadedFile("later.png", b"\x89PNG", content_type="image/png")]}, format="multipart")
    assert more.status_code == 200 and len(more.data["documents"]) == 1


# ---------------------------------------------------------------- exceptions and routing


def test_policy_exceptions_need_hr_and_a_reason(team, manager, hr, client_for):
    t = ltype(min_notice_days=14)
    soon = timezone.localdate() + timedelta(days=(7 - timezone.localdate().weekday()) % 7 or 7)
    if soon.year != timezone.localdate().year:
        pytest.skip("year boundary")
    pre = client_for(team).post("/api/leave/requests/preview/", {"leave_type": t.id, "start_date": str(soon), "end_date": str(soon)}, format="json").data
    assert [e["code"] for e in pre["exceptions"]] == ["notice"] and "HR" in pre["routed_to"]
    req = ask(client_for(team), soon, t=t).data
    assert req["exceptions"][0]["code"] == "notice"
    assert "leave_requested" in verbs_for(hr.user) and "leave_requested" in verbs_for(manager.user)

    m = client_for(manager)
    row = m.get(f"/api/leave/requests/{req['id']}/").data
    assert row["can_approve"] is False and row["can_reject"] is True
    assert m.post(f"/api/leave/requests/{req['id']}/approve/").status_code == 403

    h = client_for(hr)
    assert h.post(f"/api/leave/requests/{req['id']}/approve/").status_code == 400  # needs a reason
    ok = h.post(f"/api/leave/requests/{req['id']}/approve/", {"note": "Family emergency, approved as exception"}, format="json")
    assert ok.status_code == 200 and ok.data["override"] is True
    assert "leave_decided" in verbs_for(team.user) and "leave_decided" in verbs_for(manager.user)


def test_rejection_needs_a_reason(team, manager, client_for):
    req = ask(client_for(team), monday()).data
    m = client_for(manager)
    assert m.post(f"/api/leave/requests/{req['id']}/reject/").status_code == 400
    assert m.post(f"/api/leave/requests/{req['id']}/reject/", {"note": "Release week"}, format="json").data["status"] == "rejected"


def test_routing_without_a_manager_and_when_the_manager_is_away(developer, manager, hr, admin, client_for):
    # No manager: HR and Super Admins.
    req = ask(client_for(developer), monday()).data
    assert "leave_requested" in verbs_for(hr.user) and "leave_requested" in verbs_for(admin.user)
    assert [r["id"] for r in client_for(hr).get("/api/leave/requests/?scope=approvals").data["results"]] == [req["id"]]
    assert client_for(hr).post(f"/api/leave/requests/{req['id']}/approve/").status_code == 200  # routed to HR: no note needed

    # With a manager, HR's approvals list stays clear...
    developer.manager = manager
    developer.save()
    second = ask(client_for(developer), monday(10)).data
    assert client_for(hr).get("/api/leave/requests/?scope=approvals").data["count"] == 0
    # ...until the manager is on leave today.
    today = timezone.localdate()
    LeaveRequest.objects.create(user=manager.user, leave_type=ltype(), start_date=today, end_date=today, days=1, status="approved")
    assert [r["id"] for r in client_for(hr).get("/api/leave/requests/?scope=approvals").data["results"]] == [second["id"]]


def test_cancellations_notify_the_other_side(team, manager, client_for):
    req = ask(client_for(team), monday()).data
    client_for(manager).post(f"/api/leave/requests/{req['id']}/approve/")
    client_for(team).post(f"/api/leave/requests/{req['id']}/cancel/")
    assert "leave_cancelled" in verbs_for(manager.user)
    other = ask(client_for(team), monday(9)).data
    client_for(manager).post(f"/api/leave/requests/{other['id']}/cancel/", {"note": "Booked by mistake"}, format="json")
    n = Notification.objects.get(recipient=team.user, verb="leave_cancelled")
    assert "Booked by mistake" in n.message
    assert LeaveRequest.objects.get(pk=other["id"]).cancelled_by == manager.user


def test_policy_is_readable_by_everyone(developer, client_for):
    data = client_for(developer).get("/api/leave/policy/").data
    assert data["weekend_days"] == [5, 6] and data["half_day_enabled"] is True
    assert LeavePolicy.current().backdate_days == 7
