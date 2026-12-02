from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import BalanceView, DocumentFileView, HolidayViewSet, LeaveRequestViewSet, LeaveTypeViewSet, PolicyView, WhoIsOffView

router = DefaultRouter()
router.register("types", LeaveTypeViewSet, basename="leave-type")
router.register("holidays", HolidayViewSet, basename="holiday")
router.register("requests", LeaveRequestViewSet, basename="leave-request")

urlpatterns = [
    path("balances/", BalanceView.as_view(), name="leave-balances"),
    path("who-is-off/", WhoIsOffView.as_view(), name="who-is-off"),
    path("policy/", PolicyView.as_view(), name="leave-policy"),
    path("documents/<str:token>/", DocumentFileView.as_view(), name="leave-document-file"),
] + router.urls
