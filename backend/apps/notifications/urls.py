from django.urls import path
from rest_framework.routers import SimpleRouter

from .views import NotificationViewSet, PreferencesView, PushSubscribeView, PushTestView, SettingsView

router = SimpleRouter()
router.register("", NotificationViewSet, basename="notification")

urlpatterns = [
    path("preferences/", PreferencesView.as_view(), name="notification-preferences"),
    path("settings/", SettingsView.as_view(), name="notification-settings"),
    path("push/subscription/", PushSubscribeView.as_view(), name="push-subscription"),
    path("push/test/", PushTestView.as_view(), name="push-test"),
] + router.urls
