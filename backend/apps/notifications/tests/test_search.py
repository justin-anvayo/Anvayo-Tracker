from datetime import timedelta

import pytest
from django.utils import timezone

from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db


def test_notification_search_and_date_window(developer, manager, client_for):
    me = developer.user
    Notification.objects.create(recipient=me, actor=manager.user, title="Leave approved", message="Enjoy", verb="x", category="leave")
    old = Notification.objects.create(recipient=me, title="Bug assigned", message="WEB-4 crashes", verb="x", category="bugs")
    Notification.objects.filter(pk=old.pk).update(created_at=timezone.now() - timedelta(days=10))
    Notification.objects.create(recipient=manager.user, title="Leave approved", verb="x", category="leave")  # someone else's
    c = client_for(developer)
    titles = lambda q: sorted(n["title"] for n in c.get(f"/api/notifications/?{q}").data["results"])  # noqa: E731
    assert titles("search=approved") == ["Leave approved"]              # never another person's
    assert titles("search=crashes") == ["Bug assigned"]                 # message text
    assert titles("search=mgr") == ["Leave approved"]                   # who it came from
    assert titles("days=7") == ["Leave approved"]
    assert titles("days=30") == ["Bug assigned", "Leave approved"]
    assert titles("days=7&category=bugs") == []
