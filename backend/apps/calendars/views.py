from datetime import date as Date, timedelta

from django.conf import settings
from django.http import Http404, HttpResponse
from django.utils import timezone
from rest_framework.exceptions import ValidationError
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from .models import CalendarFeed, new_token
from .services import calendar_events

KINDS = ("issue", "leave", "holiday")


class EventsView(APIView):
    """GET ?from=YYYY-MM-DD&to=YYYY-MM-DD&kinds=issue,leave,holiday&mine=1&project=ID"""

    def get(self, request):
        try:
            start = Date.fromisoformat(request.query_params["from"])
            end = Date.fromisoformat(request.query_params["to"])
        except (KeyError, ValueError):
            raise ValidationError({"detail": "from and to are required (YYYY-MM-DD)."})
        if end < start or (end - start).days > 62:
            raise ValidationError({"detail": "Use a range of up to 62 days."})
        kinds = [k for k in request.query_params.get("kinds", ",".join(KINDS)).split(",") if k in KINDS]
        return Response(calendar_events(
            request.user, start, end, kinds, mine=request.query_params.get("mine") == "1",
            project=request.query_params.get("project") or None,
        ))


def _feed_url(request, feed):
    return request.build_absolute_uri(f"/api/calendar/ical/{feed.token}.ics")


class FeedView(APIView):
    """GET your subscription link (created on first use); POST to reset it and revoke the old one."""

    def get(self, request):
        feed, _ = CalendarFeed.objects.get_or_create(user=request.user)
        return Response({"url": _feed_url(request, feed)})

    def post(self, request):
        feed, _ = CalendarFeed.objects.get_or_create(user=request.user)
        feed.token = new_token()
        feed.save(update_fields=["token"])
        return Response({"url": _feed_url(request, feed)})


def _ics_escape(s: str) -> str:
    return s.replace("\\", "\\\\").replace(";", "\;").replace(",", "\\,").replace("\n", "\\n")


class ICalView(APIView):
    """Public, token-authenticated iCal feed: your issues due, your leave, team leave and holidays."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, token):
        feed = CalendarFeed.objects.select_related("user").filter(token=token, user__is_active=True).first()
        if not feed:
            raise Http404
        today = timezone.localdate()
        events = calendar_events(feed.user, today - timedelta(days=60), today + timedelta(days=180))
        stamp = timezone.now().strftime("%Y%m%dT%H%M%SZ")
        lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Anvayo//Tracker Calendar//EN", "CALSCALE:GREGORIAN",
                 "X-WR-CALNAME:Anvayo Tracker", "METHOD:PUBLISH"]
        for e in events:
            if e["kind"] == "issue" and not e.get("mine"):
                continue  # only your own issues in the feed
            start = Date.fromisoformat(e["start"])
            end = Date.fromisoformat(e["end"]) + timedelta(days=1)  # DTEND is exclusive for all-day events
            summary = {"issue": f"Due: {e.get('key')} {e['title']}", "leave": e["title"], "holiday": f"Holiday: {e['title']}"}[e["kind"]]
            lines += [
                "BEGIN:VEVENT", f"UID:{e['id']}@tracker", f"DTSTAMP:{stamp}",
                f"DTSTART;VALUE=DATE:{start:%Y%m%d}", f"DTEND;VALUE=DATE:{end:%Y%m%d}",
                f"SUMMARY:{_ics_escape(summary)}",
                *( [f"URL:{settings.FRONTEND_URL}{e['link']}"] if e.get("link") else [] ),
                *( ["STATUS:TENTATIVE"] if e.get("tentative") else [] ),
                "TRANSP:TRANSPARENT", "END:VEVENT",
            ]
        lines.append("END:VCALENDAR")
        resp = HttpResponse("\r\n".join(lines) + "\r\n", content_type="text/calendar; charset=utf-8")
        resp["Content-Disposition"] = 'inline; filename="tracker.ics"'
        return resp
