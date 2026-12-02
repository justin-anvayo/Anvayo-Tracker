from django.urls import path
from rest_framework.routers import DefaultRouter

from .views import TeamView, TimeEntryViewSet, TimesheetViewSet, WeekActionView, WeekView

router = DefaultRouter()
router.register("entries", TimeEntryViewSet, basename="time-entry")
router.register("timesheets", TimesheetViewSet, basename="timesheet")

urlpatterns = [
    path("week/", WeekView.as_view(), name="time-week"),
    path("week/<str:op>/", WeekActionView.as_view(), name="time-week-action"),
    path("team/", TeamView.as_view(), name="time-team"),
] + router.urls
