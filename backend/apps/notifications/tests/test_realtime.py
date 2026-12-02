import pytest
from channels.db import database_sync_to_async
from channels.testing import WebsocketCommunicator
from rest_framework_simplejwt.tokens import AccessToken

from apps.notifications.models import Notification
from apps.notifications.services import notify
from config.asgi import application

pytestmark = pytest.mark.django_db(transaction=True)


async def connect(user):
    token = await database_sync_to_async(lambda: str(AccessToken.for_user(user)))()
    comm = WebsocketCommunicator(application, f"/ws/notifications/?token={token}",
                                 headers=[(b"origin", b"http://localhost")])
    connected, _ = await comm.connect()
    return comm, connected


async def test_rejects_socket_without_token():
    comm = WebsocketCommunicator(application, "/ws/notifications/", headers=[(b"origin", b"http://localhost")])
    connected, _ = await comm.connect()
    assert not connected


async def test_employee_receives_notification_live(developer, hr):
    comm, connected = await connect(developer.user)
    assert connected
    assert await comm.receive_json_from() == {"type": "unread_count", "count": 0}

    await database_sync_to_async(notify)(developer.user, "announcement", "Office closed Friday", actor=hr.user)

    msg = await comm.receive_json_from(timeout=2)
    assert msg["type"] == "notification"
    assert msg["notification"]["title"] == "Office closed Friday"
    assert msg["notification"]["actor_name"] == hr.user.full_name
    await comm.disconnect()


async def test_other_employees_do_not_receive_it(developer, manager, hr):
    comm, _ = await connect(manager.user)
    await comm.receive_json_from()  # initial count
    await database_sync_to_async(notify)(developer.user, "announcement", "Private", actor=hr.user)
    assert await comm.receive_nothing(timeout=0.3)
    await comm.disconnect()


def test_no_self_notifications(hr):
    assert notify(hr.user, "announcement", "Hi", actor=hr.user) is None


def test_mark_all_read(developer, hr, client_for):
    notify(developer.user, "announcement", "A", actor=hr.user)
    notify(developer.user, "announcement", "B", actor=hr.user)
    c = client_for(developer)
    assert c.get("/api/notifications/unread-count/").data["count"] == 2
    assert c.post("/api/notifications/read-all/").status_code == 204
    assert Notification.objects.filter(recipient=developer.user, is_read=False).count() == 0


def test_preferences_can_turn_off_in_app(developer, hr, client_for):
    c = client_for(developer)
    prefs = c.get("/api/notifications/preferences/").data
    for p in prefs:
        if p["event"] == "announcement":
            p["in_app"], p["email"], p["push"] = False, False, False
    assert c.put("/api/notifications/preferences/", prefs, format="json").status_code == 200
    assert notify(developer.user, "announcement", "Muted", actor=hr.user) is None


def test_hr_announcement_reaches_everyone(hr, developer, manager, client_for):
    res = client_for(hr).post("/api/notifications/announce/", {"title": "Town hall at 4pm"}, format="json")
    assert res.status_code == 200 and res.data["sent"] == 2
    assert client_for(developer).post("/api/notifications/announce/", {"title": "x"}).status_code == 403
