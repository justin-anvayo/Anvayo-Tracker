from datetime import date as Date, timedelta

from django.db import transaction
from django.db.models import Sum
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.permissions import SAFE_METHODS, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.accounts.rbac import P, has
from apps.employees.access import (
    approvers_for, can_approve_time, can_view_time_of, report_user_ids, sees_all_time,
)
from apps.leave.serializers import DecisionSerializer
from apps.notifications.services import notify

from apps.projects.models import Issue, Project
from apps.projects.permissions import visible_projects

from . import services
from .models import TimeEntry, Timesheet, TimesheetEvent, is_locked, week_start
from .serializers import CorrectionSerializer, TimeEntrySerializer, TimesheetEventSerializer, TimesheetSerializer

E = TimesheetEvent.Action


def can_correct(me, owner) -> bool:
    """Administrators with the correction right, never on their own timesheet."""
    return has(me, P.CORRECT_TIMESHEETS) and me.pk != owner.pk


class CanLogTime(IsAuthenticated):
    message = "Viewers can't log time."

    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        return request.method in SAFE_METHODS or has(request.user, P.LOG_TIME)


def _parse_date(value, default=None):
    try:
        return Date.fromisoformat(value) if value else default
    except ValueError:
        raise ValidationError({"date": "Use YYYY-MM-DD."})


def _target_user(request):
    """The user whose time is being viewed (?user=), checked against the viewer's access."""
    uid = request.query_params.get("user")
    if not uid or str(uid) == str(request.user.pk):
        return request.user
    other = get_object_or_404(User, pk=uid)
    if not can_view_time_of(request.user, other):
        raise PermissionDenied("You can't see this person's time.")
    return other


class TimeEntryViewSet(viewsets.ModelViewSet):
    serializer_class = TimeEntrySerializer
    permission_classes = [CanLogTime]
    filterset_fields = ["issue", "project", "billable"]

    def get_queryset(self):
        qs = TimeEntry.objects.select_related("issue__project", "project", "user__employee")
        if self.action == "list":
            if self.request.query_params.get("issue"):
                # On an issue page show everyone's time you are allowed to see
                me = self.request.user
                if not sees_all_time(me):
                    qs = qs.filter(user_id__in=[me.pk, *report_user_ids(me)])
            else:
                qs = qs.filter(user=_target_user(self.request))
            start = _parse_date(self.request.query_params.get("from"))
            end = _parse_date(self.request.query_params.get("to"))
            if start:
                qs = qs.filter(date__gte=start)
            if end:
                qs = qs.filter(date__lte=end)
            return qs
        return qs.filter(user=self.request.user)  # only your own entries can be changed

    def perform_create(self, serializer):
        serializer.save(user=self.request.user)

    def perform_destroy(self, instance):
        if is_locked(instance.user, instance.date):
            raise ValidationError({"detail": "That week is submitted or approved and can't be changed."})
        instance.delete()


class WeekView(APIView):
    """GET ?start=YYYY-MM-DD&user=ID — a user's week: entries, daily totals and timesheet status."""

    def get(self, request):
        user = _target_user(request)
        start = week_start(_parse_date(request.query_params.get("start"), timezone.localdate()))
        end = start + timedelta(days=6)
        entries = TimeEntry.objects.filter(user=user, date__range=(start, end)).select_related("issue__project", "project", "user__employee")
        sheet = Timesheet.objects.filter(user=user, week_start=start).select_related("reviewer__employee", "user__employee").first()
        by_day = {start + timedelta(days=i): 0 for i in range(7)}
        for e in entries:
            by_day[e.date] += e.minutes
        mine = user.pk == request.user.pk
        st = sheet.status if sheet else Timesheet.Status.DRAFT
        off = services.days_off(user, start, end)
        workdays = sum(1 - off.get(d, {"fraction": 0})["fraction"] for d in by_day)
        me = request.user
        reviewer_side = can_approve_time(me, user) and not mine
        return Response({
            "week_start": start.isoformat(),
            "user": user.pk,
            "status": st,
            "timesheet": TimesheetSerializer(sheet).data if sheet else None,
            "entries": TimeEntrySerializer(entries, many=True).data,
            "days": [{"date": d.isoformat(), "minutes": m, "off": off.get(d, {}).get("label"),
                      "off_fraction": off.get(d, {}).get("fraction", 0)} for d, m in by_day.items()],
            "expected_minutes": int(workdays * 8 * 60),
            "events": TimesheetEventSerializer(sheet.events.select_related("actor__employee"), many=True).data if sheet else [],
            "can_comment": bool(sheet) and (mine or reviewer_side or can_correct(me, user)),
            "can_reopen": st == "approved" and can_correct(me, user),
            "can_correct": st in ("submitted", "approved") and can_correct(me, user),
            "total": sum(by_day.values()),
            "billable": sum(e.minutes for e in entries if e.billable),
            "can_edit": mine and st not in ("submitted", "approved") and has(request.user, P.LOG_TIME),
            "can_submit": mine and has(request.user, P.LOG_TIME) and st in ("draft", "rejected") and entries.exists() and start <= timezone.localdate(),
            "can_withdraw": mine and st == "submitted",
            "can_review": st == "submitted" and can_approve_time(request.user, user),
        })


class WeekActionView(APIView):
    """POST {week_start} to /submit/ or /withdraw/ — your own week."""

    permission_classes = [CanLogTime]

    def post(self, request, op):
        start = week_start(_parse_date(request.data.get("week_start"), timezone.localdate()))
        sheet, _ = Timesheet.objects.get_or_create(user=request.user, week_start=start)
        if op == "submit":
            if sheet.locked:
                return Response({"detail": f"This week is already {sheet.status}."}, status=400)
            total = TimeEntry.objects.filter(user=request.user, date__range=(start, start + timedelta(days=6))).aggregate(m=Sum("minutes"))["m"]
            if not total:
                return Response({"detail": "Log some time before submitting the week."}, status=400)
            sheet.status, sheet.submitted_at, sheet.note = Timesheet.Status.SUBMITTED, timezone.now(), ""
            sheet.save()
            services.log(sheet, request.user, E.SUBMITTED, (request.data.get("note") or "").strip()[:1000],
                         [{"total_minutes": total}])
            for approver in approvers_for(request.user, "time"):
                notify(
                    approver, "timesheet_submitted",
                    f"{request.user.full_name} submitted their timesheet",
                    message=f"Week of {start:%d %b} · {total / 60:.1f} h", link="/time?tab=approvals", actor=request.user,
                )
        elif op == "withdraw":
            if sheet.status != Timesheet.Status.SUBMITTED:
                return Response({"detail": "Only a submitted week can be withdrawn."}, status=400)
            sheet.status = Timesheet.Status.DRAFT
            sheet.save(update_fields=["status"])
            services.log(sheet, request.user, E.WITHDRAWN)
        else:
            return Response(status=404)
        return Response(TimesheetSerializer(sheet).data)


class TimesheetViewSet(viewsets.ReadOnlyModelViewSet):
    """?scope=mine (your own weeks) | approvals (submitted weeks you can approve) | team (your reports / everyone)."""

    serializer_class = TimesheetSerializer
    filterset_fields = ["status"]

    def get_queryset(self):
        me = self.request.user
        qs = Timesheet.objects.select_related("user__employee", "reviewer__employee")
        if sees_all_time(me):
            visible = qs
        else:
            visible = qs.filter(user_id__in=[me.pk, *report_user_ids(me)])
        if self.request.query_params.get("scope") == "mine":
            return qs.filter(user=me).order_by("-week_start")
        if self.request.query_params.get("scope") == "approvals":
            ids = [t.pk for t in visible.filter(status="submitted") if can_approve_time(me, t.user)]
            return qs.filter(pk__in=ids).order_by("week_start")
        return visible

    def _decide(self, request, new_status):
        sheet = self.get_object()
        if sheet.status != Timesheet.Status.SUBMITTED:
            return Response({"detail": f"This timesheet is {sheet.status}, not waiting for approval."}, status=400)
        if not can_approve_time(request.user, sheet.user):
            raise PermissionDenied("You can't approve this person's timesheet.")
        s = DecisionSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        note = s.validated_data.get("note", "").strip()
        if new_status == Timesheet.Status.REJECTED and not note:
            raise ValidationError({"note": "Say what needs correcting."})
        sheet.status, sheet.reviewer, sheet.reviewed_at = new_status, request.user, timezone.now()
        sheet.note = note
        sheet.save()
        services.log(sheet, request.user, E.APPROVED if new_status == Timesheet.Status.APPROVED else E.RETURNED, note)
        verb = "approved" if new_status == "approved" else "rejected and returned for correction"
        notify(
            sheet.user, "timesheet_approved" if new_status == "approved" else "timesheet_returned",
            f"Your timesheet for {sheet.week_start:%d %b} was {verb}",
            message=sheet.note, link=f"/time?week={sheet.week_start.isoformat()}", actor=request.user,
        )
        return Response(self.get_serializer(self.get_queryset().get(pk=sheet.pk)).data)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        return self._decide(request, Timesheet.Status.APPROVED)

    @action(detail=True, methods=["post"])
    def reject(self, request, pk=None):
        return self._decide(request, Timesheet.Status.REJECTED)

    @action(detail=True, methods=["get", "post"])
    def comments(self, request, pk=None):
        """GET the history; POST {body} to comment. The owner, their approvers and administrators only."""
        sheet = self.get_object()
        me = request.user
        allowed = me.pk == sheet.user_id or (can_approve_time(me, sheet.user)) or can_correct(me, sheet.user)
        if request.method == "GET":
            return Response(TimesheetEventSerializer(sheet.events.select_related("actor__employee"), many=True).data)
        if not allowed:
            raise PermissionDenied("You can't comment on this timesheet.")
        body = (request.data.get("body") or "").strip()
        if not body:
            raise ValidationError({"body": "Write a comment."})
        event = services.log(sheet, me, E.COMMENT, body[:2000])
        others = {sheet.user, sheet.reviewer, *approvers_for(sheet.user, "time")} - {None, me}
        for person in others:
            if person.pk == sheet.user_id or can_approve_time(person, sheet.user):
                whose = "your" if person.pk == sheet.user_id else f"{sheet.user.full_name}'s"
                notify(person, "timesheet_comment", f"{me.full_name} commented on {whose} timesheet",
                       message=f"Week of {sheet.week_start:%d %b}: {body[:180]}",
                       link=f"/time?week={sheet.week_start.isoformat()}" + ("" if person.pk == sheet.user_id else f"&tab=team&user={sheet.user_id}"),
                       actor=me)
        return Response(TimesheetEventSerializer(event).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["post"])
    def reopen(self, request, pk=None):
        """Administrator: send an approved week back to the employee for correction. Needs a reason."""
        sheet = self.get_object()
        me = request.user
        if not can_correct(me, sheet.user):
            raise PermissionDenied("Only an administrator can reopen an approved timesheet, and never their own.")
        if sheet.status != Timesheet.Status.APPROVED:
            return Response({"detail": "Only approved timesheets need reopening; ask the reviewer to return a submitted one."}, status=400)
        reason = (request.data.get("reason") or "").strip()
        if len(reason) < 5:
            raise ValidationError({"reason": "Explain why it's being reopened."})
        previous = sheet.reviewer
        sheet.status, sheet.note, sheet.reviewer, sheet.reviewed_at = Timesheet.Status.REJECTED, reason[:255], me, timezone.now()
        sheet.save()
        services.log(sheet, me, E.REOPENED, reason)
        notify(sheet.user, "timesheet_corrected", f"Your approved timesheet for {sheet.week_start:%d %b} was reopened for correction",
               message=reason[:200], link=f"/time?week={sheet.week_start.isoformat()}", actor=me)
        if previous and previous.pk not in (me.pk, sheet.user_id):
            notify(previous, "timesheet_corrected", f"{me.full_name} reopened {sheet.user.full_name}'s timesheet you approved",
                   message=reason[:200], link=f"/time?tab=team&user={sheet.user_id}&week={sheet.week_start.isoformat()}", actor=me)
        return Response(self.get_serializer(sheet).data)

    @action(detail=True, methods=["post"])
    @transaction.atomic
    def correct(self, request, pk=None):
        """
        Administrator: change entries in a submitted or approved week without unlocking it.
        Body: {reason, changes: [{op: add|change|delete, id?, date?, minutes?, issue?, project?, description?, billable?}]}
        All or nothing; each change is recorded with the entry before and after.
        """
        sheet = self.get_object()
        me = request.user
        if not can_correct(me, sheet.user):
            raise PermissionDenied("Only an administrator can correct a locked timesheet, and never their own.")
        if sheet.status not in (Timesheet.Status.SUBMITTED, Timesheet.Status.APPROVED):
            return Response({"detail": "This week isn't locked; the employee can edit it themselves."}, status=400)
        s = CorrectionSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        start, end = sheet.week_start, sheet.week_start + timedelta(days=6)
        owner = sheet.user
        entries = {e.pk: e for e in TimeEntry.objects.select_for_update().filter(user=owner, date__range=(start, end))}
        log = []
        for i, ch in enumerate(s.validated_data["changes"]):
            op = ch.get("op")
            where = f"Change {i + 1}"
            if op in ("change", "delete"):
                e = entries.get(int(ch.get("id") or 0))
                if not e:
                    raise ValidationError({"changes": f"{where}: that entry isn't in this week."})
                before = services.entry_snapshot(e)
                if op == "delete":
                    e.delete()
                    entries.pop(before["id"])
                    log.append({"op": "delete", "before": before, "after": None})
                    continue
            elif op == "add":
                e = TimeEntry(user=owner)
                before = None
            else:
                raise ValidationError({"changes": f"{where}: op must be add, change or delete."})
            if "date" in ch or op == "add":
                d = _parse_date(ch.get("date"))
                if not d or not start <= d <= end:
                    raise ValidationError({"changes": f"{where}: the date must be inside this week."})
                e.date = d
            if "minutes" in ch or op == "add":
                try:
                    m = int(ch.get("minutes"))
                except (TypeError, ValueError):
                    raise ValidationError({"changes": f"{where}: minutes must be a number."})
                if not 1 <= m <= 24 * 60:
                    raise ValidationError({"changes": f"{where}: between 1 minute and 24 hours."})
                e.minutes = m
            if "issue" in ch:
                e.issue = Issue.objects.filter(pk=ch["issue"], project__in=visible_projects(owner)).first() if ch["issue"] else None
                if ch["issue"] and not e.issue:
                    raise ValidationError({"changes": f"{where}: that issue isn't in a project the employee works on."})
            if "project" in ch and not e.issue_id:
                e.project = Project.objects.filter(pk=ch["project"]).first() if ch["project"] else None
            if e.issue_id:
                e.project_id = e.issue.project_id
            if "description" in ch:
                e.description = str(ch["description"])[:255]
            if "billable" in ch:
                e.billable = bool(ch["billable"])
            if not e.issue_id and not e.description:
                raise ValidationError({"changes": f"{where}: describe the work when it isn't logged against an issue."})
            e.save()
            entries[e.pk] = e
            log.append({"op": op, "before": before, "after": services.entry_snapshot(e)})
        per_day = {}
        for e in entries.values():
            per_day[e.date] = per_day.get(e.date, 0) + e.minutes
        if any(m > 24 * 60 for m in per_day.values()):
            raise ValidationError({"changes": "That would put more than 24 hours on one day."})
        reason = s.validated_data["reason"]
        services.log(sheet, me, E.CORRECTED, reason, log)
        notify(owner, "timesheet_corrected", f"{me.full_name} corrected your timesheet for {sheet.week_start:%d %b}",
               message=f"{len(log)} change(s): {reason[:180]}", link=f"/time?week={sheet.week_start.isoformat()}", actor=me)
        if sheet.reviewer and sheet.reviewer.pk not in (me.pk, owner.pk):
            notify(sheet.reviewer, "timesheet_corrected", f"{me.full_name} corrected {owner.full_name}'s timesheet you reviewed",
                   message=reason[:200], link=f"/time?tab=team&user={owner.pk}&week={sheet.week_start.isoformat()}", actor=me)
        return Response({"timesheet": self.get_serializer(sheet).data, "changes": log})


class TeamView(APIView):
    """People whose time the current user may view (for the 'Team' picker)."""

    def get(self, request):
        from apps.projects.serializers import UserMiniSerializer

        me = request.user
        qs = User.objects.filter(is_active=True).select_related("employee").order_by("first_name")
        if not sees_all_time(me):
            qs = qs.filter(pk__in=report_user_ids(me))
        return Response(UserMiniSerializer(qs.exclude(pk=me.pk), many=True).data)
