from datetime import timedelta

from django.contrib.auth import get_user_model
from django.db import transaction
from django.db.models import Count
from django.utils import timezone
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import ValidationError
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle
from rest_framework.views import APIView

from apps.accounts.permissions import HasPerm
from apps.accounts.rbac import P

from . import push
from .models import CATEGORIES, EVENTS, Notification, NotificationPreference, NotificationSettings, PushSubscription
from .serializers import (
    AnnouncementSerializer, DeviceSerializer, NotificationSerializer, PreferenceSerializer, SettingsSerializer,
    SubscribeSerializer,
)
from .services import notify, push_unread_count

User = get_user_model()


class NotificationViewSet(mixins.ListModelMixin, mixins.DestroyModelMixin, viewsets.GenericViewSet):
    """The signed-in person's own notifications only. Every query starts from recipient=request.user."""

    serializer_class = NotificationSerializer
    filterset_fields = {"is_read": ["exact"], "verb": ["exact", "in"], "category": ["exact", "in"]}
    search_fields = ["title", "message", "actor__first_name", "actor__last_name"]

    def get_queryset(self):
        qs = Notification.objects.filter(recipient=self.request.user).select_related("actor__employee")
        if self.action == "list":
            # ?days=N: only the last N days (today = 1).
            days = self.request.query_params.get("days", "")
            if days.isdigit() and int(days) > 0:
                since = timezone.localdate() - timedelta(days=int(days) - 1)
                qs = qs.filter(created_at__date__gte=since)
        return qs

    def _scoped(self, request):
        qs = self.get_queryset()
        if request.query_params.get("category"):
            qs = qs.filter(category__in=request.query_params["category"].split(","))
        return qs

    @action(detail=False, methods=["get"], url_path="unread-count")
    def unread_count(self, request):
        rows = self.get_queryset().filter(is_read=False).values("category").annotate(n=Count("id"))
        by = {r["category"]: r["n"] for r in rows}
        return Response({"count": sum(by.values()), "by_category": {k: by.get(k, 0) for k in CATEGORIES}})

    @action(detail=True, methods=["post"])
    def read(self, request, pk=None):
        updated = self.get_queryset().filter(pk=pk, is_read=False).update(is_read=True)
        if updated:
            push_unread_count(request.user)  # keeps the bell in sync across open tabs
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["post"])
    def unread(self, request, pk=None):
        if self.get_queryset().filter(pk=pk, is_read=True).update(is_read=False):
            push_unread_count(request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=["post"], url_path="read-all")
    def read_all(self, request):
        """Mark everything read, or only one category with ?category=bug."""
        self._scoped(request).filter(is_read=False).update(is_read=True)
        push_unread_count(request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)

    def perform_destroy(self, instance):
        was_unread = not instance.is_read
        instance.delete()
        if was_unread:
            push_unread_count(self.request.user)

    @action(detail=False, methods=["post"], permission_classes=[HasPerm(P.ANNOUNCE)])
    def announce(self, request):
        s = AnnouncementSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        recipients = User.objects.filter(is_active=True)
        if s.validated_data.get("department"):
            recipients = recipients.filter(employee__department_id=s.validated_data["department"])
        verb = "admin_update" if s.validated_data.get("important") else "announcement"
        sent = 0
        with transaction.atomic():
            for user in recipients:
                if notify(user, verb, s.validated_data["title"],
                          message=s.validated_data.get("message", ""), link="/notifications", actor=request.user):
                    sent += 1
        return Response({"sent": sent})


def _pref_rows(user):
    saved = {p.event: p for p in NotificationPreference.objects.filter(user=user)}
    rows = []
    for key, meta in EVENTS.items():
        p = saved.get(key)
        rows.append({
            "event": key, "label": meta["label"], "category": meta["category"], "important": bool(meta.get("important")),
            "in_app": True if meta.get("important") else (p.in_app if p else True),
            "push": p.push if p and p.push is not None else meta.get("push", False),
            "email": p.email if p else meta.get("email", False),
        })
    return rows


class PreferencesView(APIView):
    """Per-event switches for the signed-in person."""

    def get(self, request):
        return Response(_pref_rows(request.user))

    def put(self, request):
        s = PreferenceSerializer(data=request.data, many=True)
        s.is_valid(raise_exception=True)
        for item in s.validated_data:
            defaults = {"in_app": item["in_app"] or bool(EVENTS[item["event"]].get("important")), "email": item["email"]}
            if "push" in item:
                defaults["push"] = item["push"]
            NotificationPreference.objects.update_or_create(user=request.user, event=item["event"], defaults=defaults)
        return self.get(request)


class SettingsView(APIView):
    """Master switches (in-app, push, email, sound), plus what the browser needs to subscribe to push."""

    def _data(self, request):
        settings_obj = NotificationSettings.of(request.user)
        endpoint = request.query_params.get("endpoint", "")
        devices = PushSubscription.objects.filter(user=request.user)
        return {
            **SettingsSerializer(settings_obj).data,
            "push_available": push.enabled(),
            "vapid_public_key": push.vapid_keys().get("public_key", ""),
            "devices": DeviceSerializer(devices, many=True, context={"endpoint": endpoint}).data,
            "categories": CATEGORIES,
        }

    def get(self, request):
        return Response(self._data(request))

    def patch(self, request):
        obj, _ = NotificationSettings.objects.get_or_create(user=request.user)
        s = SettingsSerializer(obj, data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        s.save()
        return Response(self._data(request))


class PushSubscribeView(APIView):
    """Register (POST) or forget (DELETE) this browser for push. A browser belongs to one person at a time."""

    def post(self, request):
        if not push.enabled():
            raise ValidationError("Browser push isn't configured on this server.")
        s = SubscribeSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        if not push.allowed_endpoint(d["endpoint"]):
            raise ValidationError({"endpoint": "Not a recognised browser push service."})
        # The same browser signing in as someone else takes the subscription over: the previous
        # person must not keep getting alerts on a machine they are no longer signed in to.
        sub, created = PushSubscription.objects.update_or_create(
            endpoint=d["endpoint"],
            defaults={"user": request.user, "p256dh": d["p256dh"], "auth": d["auth"],
                      "user_agent": d.get("user_agent", "")[:300], "failures": 0, "last_error": ""},
        )
        return Response(DeviceSerializer(sub, context={"endpoint": sub.endpoint}).data,
                        status=status.HTTP_201_CREATED if created else status.HTTP_200_OK)

    def delete(self, request):
        endpoint = request.data.get("endpoint") or request.query_params.get("endpoint")
        device = request.data.get("id") or request.query_params.get("id")
        qs = PushSubscription.objects.filter(user=request.user)
        if endpoint:
            qs.filter(endpoint=endpoint).delete()
        elif device:
            qs.filter(pk=device).delete()
        else:
            raise ValidationError("Give endpoint or id.")
        return Response(status=status.HTTP_204_NO_CONTENT)


class PushTestView(APIView):
    """Send a test push to the caller's own browsers, to check delivery while Tracker is in the background."""

    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "push_test"

    def post(self, request):
        subs = list(PushSubscription.objects.filter(user=request.user))
        if not subs:
            raise ValidationError("No browser is set up for push yet. Turn on browser notifications first.")
        n = Notification(recipient=request.user, verb="admin_update", category="system", title="Test notification from Anvayo Tracker",
                         message="If you can see this, browser push works on this device.", link="/settings/notifications")
        n.pk = 0
        payload = push.payload_for(n, sound=NotificationSettings.of(request.user).sound, unread=0)
        payload["tag"] = "tracker-test"
        delay = min(max(int(request.data.get("delay", 0) or 0), 0), 30)
        from .tasks import send_test_push

        if delay:
            send_test_push.apply_async((request.user.pk, payload), countdown=delay)
            return Response({"queued": len(subs), "delay": delay})
        ok = sum(push.send(s, payload, "high") for s in subs)
        return Response({"sent": ok, "devices": len(subs)})
