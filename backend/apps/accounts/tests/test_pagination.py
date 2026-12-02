"""Every list uses the same pager; a page past the end (after deleting the last row on it) must not blank the list."""
import pytest

from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db


def test_page_past_the_end_returns_the_last_page(developer, client_for):
    Notification.objects.bulk_create([Notification(recipient=developer.user, title=f"n{i}", verb="test") for i in range(12)])
    c = client_for(developer)
    res = c.get("/api/notifications/?page=2&page_size=10")
    assert res.status_code == 200 and res.data["count"] == 12 and len(res.data["results"]) == 2
    res = c.get("/api/notifications/?page=7&page_size=10")
    assert res.status_code == 200 and len(res.data["results"]) == 2 and res.data["next"] is None
    assert c.get("/api/notifications/?page=abc").status_code == 404


def test_empty_list_page_one_is_fine(developer, client_for):
    res = client_for(developer).get("/api/notifications/?page=3&page_size=10")
    assert res.status_code == 200 and res.data["count"] == 0
