from django.urls import path

from .views import EventsView, FeedView, ICalView

urlpatterns = [
    path("events/", EventsView.as_view(), name="calendar-events"),
    path("feed/", FeedView.as_view(), name="calendar-feed"),
    path("ical/<str:token>.ics", ICalView.as_view(), name="calendar-ical"),
]
