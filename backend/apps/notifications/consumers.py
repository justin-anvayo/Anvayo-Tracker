from channels.db import database_sync_to_async
from channels.generic.websocket import AsyncJsonWebsocketConsumer
from django.core.cache import cache

from .models import Notification
from .services import PRESENCE_TTL, presence_key, user_group


class NotificationConsumer(AsyncJsonWebsocketConsumer):
    """
    One socket per open browser tab. Joins the group user_<id>, so it only ever receives that
    person's notifications. Tabs report whether they are visible and focused ("presence"), which
    decides whether a browser push is also needed.
    """

    async def connect(self):
        user = self.scope["user"]
        if not user.is_authenticated:
            await self.close(code=4401)
            return
        self.user_id = user.pk
        self.group = user_group(user.pk)
        await self.channel_layer.group_add(self.group, self.channel_name)
        await self.accept()
        await self.send_json({"type": "unread_count", "count": await self._unread(user)})

    async def disconnect(self, code):
        if hasattr(self, "group"):
            await self._set_present(False)
            await self.channel_layer.group_discard(self.group, self.channel_name)

    async def receive_json(self, content, **kwargs):
        kind = content.get("type")
        if kind == "ping":
            await self.send_json({"type": "pong"})
        elif kind == "presence":
            await self._set_present(bool(content.get("visible")))

    # --- messages sent to the group by notify() ---------------------------
    async def notify(self, event):
        await self.send_json({"type": "notification", "notification": event["data"], "sound": event.get("sound", True)})

    async def unread_count(self, event):
        await self.send_json({"type": "unread_count", "count": event["count"]})

    @database_sync_to_async
    def _set_present(self, visible):
        key = presence_key(self.user_id)
        if visible:
            cache.set(key, self.channel_name, PRESENCE_TTL)
        elif cache.get(key) == self.channel_name:
            # Only the tab that claimed presence clears it; another visible tab re-claims within 20 s.
            cache.delete(key)

    @database_sync_to_async
    def _unread(self, user):
        return Notification.objects.filter(recipient=user, is_read=False).count()
