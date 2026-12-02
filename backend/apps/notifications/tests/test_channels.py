"""Notification channels: preferences, presence-aware push, Web Push protocol, subscription safety, categories, events."""
import base64
import json
from datetime import date, timedelta
from unittest import mock

import http_ece
import jwt
import pytest
from channels.db import database_sync_to_async
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import ec
from django.contrib.auth.tokens import default_token_generator
from django.core.cache import cache
from django.utils.encoding import force_bytes
from django.utils.http import urlsafe_base64_encode
from rest_framework.test import APIClient

from apps.accounts.models import Role
from apps.notifications import push
from apps.notifications.models import Notification, NotificationSettings, PushSubscription
from apps.notifications.services import is_present, notify
from apps.projects.models import Project
from conftest import make_employee

pytestmark = pytest.mark.django_db(transaction=True)

FCM = "https://fcm.googleapis.com/fcm/send/abc123"


def b64(b):
    return base64.urlsafe_b64encode(b).rstrip(b"=").decode()


def unb64(s):
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))


def browser_keys():
    """What a browser generates when it subscribes: an ECDH P-256 key pair and a 16-byte auth secret."""
    key = ec.generate_private_key(ec.SECP256R1())
    public = key.public_key().public_bytes(serialization.Encoding.X962, serialization.PublicFormat.UncompressedPoint)
    auth = b"0123456789abcdef"
    return key, b64(public), b64(auth), auth


def subscribe(user, endpoint=FCM):
    _, p256dh, auth, _ = browser_keys()
    return PushSubscription.objects.create(user=user, endpoint=endpoint, p256dh=p256dh, auth=auth, user_agent="Chrome/131 Mac OS X")


@pytest.fixture(autouse=True)
def vapid(settings):
    keys = push.generate_keys()
    settings.VAPID_PUBLIC_KEY, settings.VAPID_PRIVATE_KEY = keys["public_key"], keys["private_key"]
    push.vapid_keys.cache_clear()
    yield keys
    push.vapid_keys.cache_clear()


@pytest.fixture(autouse=True)
def clean_cache():
    cache.clear()
    yield
    cache.clear()


@pytest.fixture
def sent():
    """Captures push deliveries instead of calling the real push service."""
    with mock.patch("apps.notifications.push.send", return_value=True) as m:
        yield m


# ---------------------------------------------------------------- channels and preferences


def test_push_goes_out_when_person_is_away_but_not_while_they_are_looking(developer, hr, sent):
    subscribe(developer.user)
    notify(developer.user, "announcement", "Away", actor=hr.user)
    assert sent.call_count == 1
    payload = sent.call_args.args[1]
    assert payload["title"] == "Away" and payload["url"] == "/notifications" and payload["tag"].startswith("tracker-")

    cache.set(f"notif:present:{developer.user.pk}", "tab-1", 45)  # a visible, focused tab
    notify(developer.user, "announcement", "Looking", actor=hr.user)
    assert sent.call_count == 1  # the in-app toast covers it


def test_no_push_without_a_subscribed_browser(developer, hr, sent):
    notify(developer.user, "announcement", "Hi", actor=hr.user)
    assert sent.call_count == 0


def test_master_switches_and_event_switches(developer, hr, sent, client_for):
    subscribe(developer.user)
    c = client_for(developer)
    assert c.patch("/api/notifications/settings/", {"push": False, "sound": False}, format="json").data["push"] is False
    notify(developer.user, "announcement", "No push", actor=hr.user)
    assert sent.call_count == 0

    c.patch("/api/notifications/settings/", {"push": True}, format="json")
    prefs = c.get("/api/notifications/preferences/").data
    for p in prefs:
        if p["event"] == "announcement":
            p["push"] = False
    c.put("/api/notifications/preferences/", prefs, format="json")
    notify(developer.user, "announcement", "Event push off", actor=hr.user)
    assert sent.call_count == 0
    notify(developer.user, "leave_decided", "Still pushed", actor=hr.user)
    assert sent.call_count == 1 and sent.call_args.args[1]["silent"] is True  # sound off → silent notification

    # In-app off everywhere: the record is kept for history but never counted as unread.
    c.patch("/api/notifications/settings/", {"in_app": False, "push": False, "email": False}, format="json")
    assert notify(developer.user, "leave_decided", "Nothing", actor=hr.user) is None


def test_important_updates_cannot_be_muted_in_app(developer, hr, client_for):
    c = client_for(developer)
    c.patch("/api/notifications/settings/", {"in_app": False}, format="json")
    prefs = c.get("/api/notifications/preferences/").data
    for p in prefs:
        p["in_app"] = False
    rows = {p["event"]: p for p in c.put("/api/notifications/preferences/", prefs, format="json").data}
    assert rows["admin_update"]["in_app"] is True and rows["admin_update"]["important"] is True

    res = client_for(hr).post("/api/notifications/announce/", {"title": "Office closed Monday", "important": True}, format="json")
    assert res.status_code == 200
    n = Notification.objects.get(recipient=developer.user, title="Office closed Monday")
    assert n.verb == "admin_update" and n.category == "system" and not n.is_read


def test_email_follows_preferences(developer, hr, mailoutbox, client_for):
    notify(developer.user, "leave_decided", "Your leave was approved", actor=hr.user)
    assert len(mailoutbox) == 1 and "settings/notifications" in mailoutbox[0].body
    client_for(developer).patch("/api/notifications/settings/", {"email": False}, format="json")
    notify(developer.user, "leave_decided", "Again", actor=hr.user)
    assert len(mailoutbox) == 1


# ---------------------------------------------------------------- Web Push protocol


def test_web_push_message_is_encrypted_for_the_browser_and_signed_with_vapid(developer):
    """Run the real pywebpush code, capture the HTTP request, and decrypt it the way a browser would."""
    key, p256dh, auth_b64, auth = browser_keys()
    sub = PushSubscription.objects.create(user=developer.user, endpoint=FCM, p256dh=p256dh, auth=auth_b64)
    captured = {}

    def fake_post(url, data=None, headers=None, timeout=None, **kw):
        captured.update(url=url, data=data, headers=headers)
        return mock.Mock(status_code=201, text="")

    with mock.patch("pywebpush.requests.post", side_effect=fake_post):
        assert push.send(sub, {"title": "BUG-007 was reopened", "url": "/issues/7"}, "high")

    h = captured["headers"]
    assert captured["url"] == FCM and h["content-encoding"] == "aes128gcm" and h["Urgency"] == "high"
    assert int(h["ttl"]) == 86400
    body = http_ece.decrypt(captured["data"], private_key=key, auth_secret=auth, version="aes128gcm")
    assert json.loads(body) == {"title": "BUG-007 was reopened", "url": "/issues/7"}

    # VAPID: a JWT for the push service's origin, signed by our key, plus our public key.
    scheme, _, params = h["authorization"].partition(" ")
    assert scheme == "vapid"
    parts = dict(p.strip().split("=", 1) for p in params.split(","))
    assert parts["k"] == push.vapid_keys()["public_key"]
    pub = ec.EllipticCurvePublicKey.from_encoded_point(ec.SECP256R1(), unb64(parts["k"]))
    claims = jwt.decode(parts["t"], pub, algorithms=["ES256"], audience="https://fcm.googleapis.com")
    assert claims["sub"].startswith("mailto:")
    sub.refresh_from_db()
    assert sub.last_success_at and sub.failures == 0


def test_expired_subscription_is_removed(developer):
    from pywebpush import WebPushException

    sub = subscribe(developer.user)
    gone = WebPushException("Gone", response=mock.Mock(status_code=410))
    with mock.patch("pywebpush.webpush", side_effect=gone):
        assert push.send(sub, {"title": "x"}) is False
    assert not PushSubscription.objects.filter(pk=sub.pk).exists()


# ---------------------------------------------------------------- subscriptions are safe and personal


def test_subscribe_only_to_known_push_services(developer, client_for):
    c = client_for(developer)
    _, p256dh, auth, _ = browser_keys()
    for bad in ["http://fcm.googleapis.com/x", "https://169.254.169.254/latest", "https://evil.example.com/fcm.googleapis.com",
                "https://fcm.googleapis.com.evil.com/x", "https://localhost:8000/api/"]:
        res = c.post("/api/notifications/push/subscription/", {"endpoint": bad, "p256dh": p256dh, "auth": auth}, format="json")
        assert res.status_code == 400, bad
    for good in [FCM, "https://updates.push.services.mozilla.com/wpush/v2/x", "https://web.push.apple.com/abc",
                 "https://wns2-par02p.notify.windows.com/w/?token=x"]:
        res = c.post("/api/notifications/push/subscription/", {"endpoint": good, "p256dh": p256dh, "auth": auth}, format="json")
        assert res.status_code == 201, good


def test_a_browser_belongs_to_whoever_signed_in_last(developer, manager, client_for):
    _, p256dh, auth, _ = browser_keys()
    body = {"endpoint": FCM, "p256dh": p256dh, "auth": auth}
    client_for(developer).post("/api/notifications/push/subscription/", body, format="json")
    client_for(manager).post("/api/notifications/push/subscription/", body, format="json")
    assert PushSubscription.objects.get(endpoint=FCM).user == manager.user

    # Someone else can't remove or see it.
    client_for(developer).delete("/api/notifications/push/subscription/", {"endpoint": FCM}, format="json")
    assert PushSubscription.objects.filter(endpoint=FCM).exists()
    assert client_for(developer).get("/api/notifications/settings/").data["devices"] == []
    devices = client_for(manager).get(f"/api/notifications/settings/?endpoint={FCM}").data["devices"]
    assert devices[0]["is_this_device"] is True and devices[0]["label"] == "Browser"
    client_for(manager).delete("/api/notifications/push/subscription/", {"endpoint": FCM}, format="json")
    assert not PushSubscription.objects.exists()


def test_test_push_goes_only_to_my_devices(developer, manager, client_for, sent):
    subscribe(developer.user)
    subscribe(manager.user, endpoint=FCM + "-other")
    res = client_for(developer).post("/api/notifications/push/test/", {}, format="json")
    assert res.data == {"sent": 1, "devices": 1}
    assert sent.call_args.args[0].user == developer.user
    assert client_for(make_employee("x@test.com", Role.DEVELOPER, developer.department, "T090")).post(
        "/api/notifications/push/test/", {}, format="json").status_code == 400


# ---------------------------------------------------------------- notification center


def test_categories_unread_counts_and_personal_actions(developer, manager, hr, client_for):
    a = notify(developer.user, "leave_decided", "Leave", actor=hr.user)
    notify(developer.user, "bug_reopened", "Bug", actor=hr.user)
    notify(developer.user, "announcement", "News", actor=hr.user)
    theirs = notify(manager.user, "leave_decided", "Not yours", actor=hr.user)
    c = client_for(developer)

    counts = c.get("/api/notifications/unread-count/").data
    assert counts["count"] == 3 and counts["by_category"]["leave"] == 1 and counts["by_category"]["bug"] == 1
    res = c.get("/api/notifications/?category=bug").data
    assert [n["title"] for n in res["results"]] == ["Bug"] and res["results"][0]["category_label"] == "Bugs"

    c.post("/api/notifications/read-all/?category=leave")
    assert c.get("/api/notifications/unread-count/").data["count"] == 2
    c.post(f"/api/notifications/{a.pk}/unread/")
    assert c.get("/api/notifications/unread-count/").data["count"] == 3

    # Another person's notification can't be read, unread or deleted.
    c.post(f"/api/notifications/{theirs.pk}/read/")
    assert c.delete(f"/api/notifications/{theirs.pk}/").status_code == 404
    theirs.refresh_from_db()
    assert not theirs.is_read
    assert c.delete(f"/api/notifications/{a.pk}/").status_code == 204


async def test_presence_follows_the_tab(developer):
    from rest_framework_simplejwt.tokens import AccessToken
    from channels.testing import WebsocketCommunicator
    from config.asgi import application

    token = await database_sync_to_async(lambda: str(AccessToken.for_user(developer.user)))()
    comm = WebsocketCommunicator(application, f"/ws/notifications/?token={token}", headers=[(b"origin", b"http://localhost")])
    assert (await comm.connect())[0]
    await comm.receive_json_from()
    await comm.send_json_to({"type": "presence", "visible": True})
    await comm.send_json_to({"type": "ping"})
    await comm.receive_json_from()
    assert await database_sync_to_async(is_present)(developer.user.pk)
    await comm.send_json_to({"type": "presence", "visible": False})
    await comm.send_json_to({"type": "ping"})
    await comm.receive_json_from()
    assert not await database_sync_to_async(is_present)(developer.user.pk)
    await comm.send_json_to({"type": "presence", "visible": True})
    await comm.disconnect()
    assert not await database_sync_to_async(is_present)(developer.user.pk)


# ---------------------------------------------------------------- events


@pytest.fixture
def admin(department):
    return make_employee("admin@test.com", Role.SUPER_ADMIN, department, "T080")


def test_hr_events_registered_joined_resigned(hr, admin, manager, department, client_for):
    res = client_for(hr).post("/api/employees/", {
        "email": "neha@test.com", "first_name": "Neha", "last_name": "Shah", "emp_code": "E900",
        "department": department.id, "designation": "Developer", "join_date": "2026-12-01",
        "manager": manager.id, "role": "developer",
    }, format="json")
    assert res.status_code == 201, res.data
    assert Notification.objects.filter(recipient=admin.user, verb="employee_registered").exists()
    assert not Notification.objects.filter(recipient=hr.user, verb="employee_registered").exists()  # did it themselves

    from apps.accounts.models import User
    user = User.objects.get(email="neha@test.com")
    APIClient().post("/api/auth/set-password/", {"uid": urlsafe_base64_encode(force_bytes(user.pk)),
                                                 "token": default_token_generator.make_token(user), "password": "Tr@cker-2026!"})
    assert set(Notification.objects.filter(verb="employee_joined").values_list("recipient__email", flat=True)) == {
        "hr@test.com", "admin@test.com", "mgr@test.com"}

    emp = user.employee
    client_for(hr).post(f"/api/employees/{emp.id}/resign/", {"exit_date": (date.today() + timedelta(days=30)).isoformat()}, format="json")
    assert Notification.objects.filter(recipient=admin.user, verb="employee_resigned").exists()
    assert Notification.objects.filter(recipient=manager.user, verb="team_member_leaving").exists()


def test_bug_events_reach_the_right_people(manager, developer, department, client_for):
    qa = make_employee("qa@test.com", Role.QA, department, "T081")
    other = make_employee("dev2@test.com", Role.DEVELOPER, department, "T082")
    project = Project.objects.create(key="WEB", name="Web", lead=manager.user)
    project.members.add(manager.user, developer.user, qa.user, other.user)
    q, dev = client_for(qa), client_for(developer)
    bug = q.post("/api/bugs/", {"project": project.id, "title": "Crash", "assignee": developer.user.id,
                                "steps_to_reproduce": "1", "actual_result": "boom"}, format="json").data
    bid = bug["id"]
    assert Notification.objects.filter(recipient=developer.user, verb="bug_assigned").exists()

    dev.post(f"/api/issues/{bid}/comments/", {"body": "Looking"}, format="json")
    assert Notification.objects.filter(recipient=qa.user, verb="bug_commented").exists()

    dev.post(f"/api/bugs/{bid}/transition/", {"to": "in_progress"}, format="json")
    assert Notification.objects.filter(recipient=qa.user, verb="bug_in_progress").exists()

    client_for(manager).patch(f"/api/bugs/{bid}/", {"assignee": other.user.id}, format="json")
    assert Notification.objects.filter(recipient=other.user, verb="bug_assigned").exists()
    assert Notification.objects.filter(recipient=developer.user, verb="bug_reassigned").exists()
    assert Notification.objects.filter(recipient=qa.user, verb="bug_reassigned").exists()

    client_for(other).post(f"/api/bugs/{bid}/transition/", {"to": "in_progress"}, format="json")  # reassigning restarts at Assigned
    res = client_for(other).post(f"/api/bugs/{bid}/transition/", {"to": "fixed", "fix_details": "Null check"}, format="json")
    assert res.status_code == 200, res.data
    assert Notification.objects.filter(recipient=qa.user, verb="bug_ready_for_qa").exists()
    q.post(f"/api/bugs/{bid}/transition/", {"to": "under_qa"}, format="json")
    res = q.post(f"/api/bugs/{bid}/transition/", {"to": "verified"}, format="json")
    assert res.status_code == 200, res.data
    assert Notification.objects.filter(recipient=other.user, verb="bug_verified").exists()
    assert set(Notification.objects.values_list("category", flat=True)) == {"bug"}


def test_timesheet_returned_for_correction(manager, department, client_for):
    from apps.timesheets.models import Timesheet, week_start

    dev = make_employee("rep@test.com", Role.DEVELOPER, department, "T083", manager=manager)
    sheet = Timesheet.objects.create(user=dev.user, week_start=week_start(date.today()) - timedelta(days=7), status="submitted")
    res = client_for(manager).post(f"/api/time/timesheets/{sheet.id}/reject/", {"note": "Missing Friday"}, format="json")
    assert res.status_code == 200, res.data
    n = Notification.objects.get(recipient=dev.user)
    assert n.verb == "timesheet_returned" and "returned for correction" in n.title and n.message == "Missing Friday"
    assert n.category == "timesheet"


def test_vapid_public_key_is_served_but_private_key_never_is(developer, client_for):
    data = client_for(developer).get("/api/notifications/settings/").data
    assert data["push_available"] is True and len(unb64(data["vapid_public_key"])) == 65
    assert push.vapid_keys()["private_key"] not in json.dumps(data)
    assert NotificationSettings.of(developer.user).sound is True
