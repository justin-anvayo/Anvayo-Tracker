from datetime import date as Date, timedelta

from django.core import signing
from django.db import transaction
from django.db.models import Q
from django.http import FileResponse, Http404
from django.utils import timezone
from rest_framework import mixins, permissions, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.accounts.rbac import P, has
from apps.employees.access import can_approve_leave, is_admin, report_user_ids, sees_all_leave
from apps.notifications.services import notify
from apps.projects.serializers import check_upload, classify

from .models import Holiday, LeaveDocument, LeavePolicy, LeaveRequest, LeaveType
from .serializers import (
    DecisionSerializer, HolidaySerializer, LeavePolicySerializer, LeavePreviewSerializer, LeaveRequestSerializer,
    LeaveTypeSerializer, WhoIsOffSerializer,
)
from .services import balances, evaluate, is_exceptional, manager_of, routed_to

MAX_DOCUMENTS = 5


def _span(req):
    if req.start_date == req.end_date:
        half = f" ({req.get_half_day_part_display().lower()})" if req.half_day and req.half_day_part else (" (half day)" if req.half_day else "")
        return f"{req.start_date:%d %b %Y}{half}"
    return f"{req.start_date:%d %b} – {req.end_date:%d %b %Y}"


def _add_documents(req, files, user):
    if len(files) + req.documents.count() > MAX_DOCUMENTS:
        raise ValidationError({"documents": f"Attach at most {MAX_DOCUMENTS} documents."})
    for f in files:
        try:
            check_upload(f)
        except Exception as e:  # serializers.ValidationError from check_upload
            raise ValidationError({"documents": getattr(e, "detail", str(e))})
        _, ctype = classify(f.name)
        LeaveDocument.objects.create(request=req, file=f, name=f.name[:255], size=f.size, content_type=ctype, uploaded_by=user)


class ReadOnlyOrLeaveAdmin(permissions.IsAuthenticated):
    """Everyone logged in reads leave types / holidays; HR and super admins change them."""

    message = "Only HR or an admin can change leave settings."

    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        return request.method in permissions.SAFE_METHODS or has(request.user, P.MANAGE_LEAVE_SETTINGS)


class LeaveTypeViewSet(viewsets.ModelViewSet):
    serializer_class = LeaveTypeSerializer
    permission_classes = [ReadOnlyOrLeaveAdmin]
    pagination_class = None

    def get_queryset(self):
        qs = LeaveType.objects.all()
        return qs if self.request.query_params.get("all") == "1" else qs.filter(is_active=True)

    def destroy(self, request, *args, **kwargs):
        lt = self.get_object()
        if lt.requests.exists():
            lt.is_active = False  # keep history
            lt.save(update_fields=["is_active"])
            return Response(status=status.HTTP_204_NO_CONTENT)
        return super().destroy(request, *args, **kwargs)


class HolidayViewSet(viewsets.ModelViewSet):
    serializer_class = HolidaySerializer
    permission_classes = [ReadOnlyOrLeaveAdmin]
    pagination_class = None

    def get_queryset(self):
        year = self.request.query_params.get("year")
        qs = Holiday.objects.all()
        return qs.filter(date__year=year) if year and year.isdigit() else qs


class LeaveRequestViewSet(mixins.CreateModelMixin, mixins.ListModelMixin, mixins.RetrieveModelMixin, viewsets.GenericViewSet):
    """
    ?scope=mine (default)   your own requests
    ?scope=approvals        pending requests you can approve
    ?scope=team             your reports' requests (everyone's for HR / admins)
    Narrowing (any scope): ?search= name / email / employee ID / reason / leave type, ?status=, ?leave_type=,
    ?department=, ?user=, ?from=YYYY-MM-DD&to=YYYY-MM-DD (leave that overlaps the range).
    """

    serializer_class = LeaveRequestSerializer
    filterset_fields = ["status", "leave_type"]
    search_fields = ["user__first_name", "user__last_name", "user__email", "user__employee__emp_code", "reason", "leave_type__name"]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def _visible_users(self):
        me = self.request.user
        if sees_all_leave(me):
            return None  # everyone
        return report_user_ids(me)

    def get_queryset(self):
        me = self.request.user
        qs = LeaveRequest.objects.select_related(
            "user__employee__department", "user__employee__manager__user", "leave_type", "approver__employee",
            "cancelled_by__employee",
        ).prefetch_related("documents").order_by("-start_date", "-id")
        scope = self.request.query_params.get("scope", "mine")
        if self.action != "list":
            visible = self._visible_users()
            return qs if visible is None else qs.filter(Q(user=me) | Q(user_id__in=visible))
        qs = self._narrow(qs)
        if scope == "mine":
            return qs.filter(user=me)
        visible = self._visible_users()
        others = qs if visible is None else qs.filter(user_id__in=visible)
        if scope == "approvals":
            # What's routed to me: my reports' requests, and for HR / Super Admins the ones with no
            # available manager, policy exceptions, and requests that waited too long.
            pending = qs.filter(status="pending") if visible is None else qs.filter(Q(user_id__in=visible) | Q(user=me), status="pending")
            ids = [r.pk for r in pending if me in routed_to(r) and can_approve_leave(me, r.user)]
            return qs.filter(pk__in=ids).order_by("start_date")
        if scope == "team":
            return others.exclude(user=me)
        return qs.none()

    def _narrow(self, qs):
        """Filters on top of the scope. They only ever remove rows, so they can't widen what someone sees."""
        p = self.request.query_params
        if p.get("department", "").isdigit():
            qs = qs.filter(user__employee__department_id=p["department"])
        if p.get("user", "").isdigit():
            qs = qs.filter(user_id=p["user"])
        try:
            if p.get("from"):
                qs = qs.filter(end_date__gte=Date.fromisoformat(p["from"]))
            if p.get("to"):
                qs = qs.filter(start_date__lte=Date.fromisoformat(p["to"]))
        except ValueError:
            raise ValidationError({"from": "Use dates like 2026-12-31."})
        return qs

    @transaction.atomic
    def perform_create(self, serializer):
        who = self.request.user
        User.objects.select_for_update().filter(pk=who.pk).first()  # one request at a time per person (no double submit)
        v = serializer.validated_data
        from .services import overlapping

        if overlapping(who, v["start_date"], v["end_date"], half_part=v.get("half_day_part", "") if v.get("half_day") else "").exists():
            raise ValidationError({"start_date": "You already have leave booked on some of these dates."})
        req = serializer.save(user=who, days=v["days"], exceptions=v["exceptions"])
        _add_documents(req, self.request.FILES.getlist("documents"), who)
        serializer.instance = self.get_queryset().get(pk=req.pk)  # response includes the documents
        flags = "; ".join(e["message"] for e in req.exceptions)
        for approver in routed_to(req):
            if approver.pk == who.pk:
                continue
            notify(
                approver, "leave_requested",
                f"{who.full_name} requested {req.days:g} day(s) of {req.leave_type.name}" + (" (needs HR approval)" if req.exceptions else ""),
                message=_span(req) + (f": {req.reason[:150]}" if req.reason else "") + (f" · {flags}" if flags else ""),
                link="/leave?tab=approvals", actor=who,
            )

    @action(detail=False, methods=["post"])
    def preview(self, request):
        """Check a request before sending it: days, problems, policy exceptions, who it goes to."""
        s = LeavePreviewSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        d = s.validated_data
        ev = evaluate(request.user, d["leave_type"], d["start_date"], d["end_date"], d["half_day"],
                      d["half_day_part"] if d["half_day"] else "", d["reason"], documents=max(d["documents"], 1))
        data = ev.as_dict()
        missing_doc = ev.document_required and d["documents"] < 1
        data["document_required"] = ev.document_required
        data["document_missing"] = missing_doc
        probe = LeaveRequest(user=request.user, exceptions=ev.exceptions, created_at=timezone.now())
        people = routed_to(probe)
        mgr = manager_of(request.user)
        data["routed_to"] = (f"{mgr.full_name} and HR" if mgr and ev.exceptions else mgr.full_name if mgr and people and people[0] == mgr
                             else "HR and Super Admins")
        return Response(data)

    @action(detail=True, methods=["post"], parser_classes=[MultiPartParser])
    def documents(self, request, pk=None):
        req = self.get_object()
        if req.user_id != request.user.pk or req.status not in ("pending", "approved"):
            raise PermissionDenied("Only the person on leave can add documents, while it's pending or approved.")
        files = request.FILES.getlist("documents")
        if not files:
            raise ValidationError({"documents": "Choose a file."})
        _add_documents(req, files, request.user)
        for person in routed_to(req) if req.status == "pending" else [req.approver]:
            notify(person, "leave_requested", f"{request.user.full_name} added a document to their leave request",
                   message=f"{req.leave_type.name} · {_span(req)}", link="/leave?tab=approvals", actor=request.user)
        return Response(self.get_serializer(self.get_queryset().get(pk=req.pk)).data)

    def _decide(self, request, new_status):
        req = self.get_object()
        if req.status != "pending":
            return Response({"detail": f"This request is already {req.status}."}, status=400)
        me = request.user
        if not can_approve_leave(me, req.user):
            raise PermissionDenied("You can't approve this person's leave.")
        if new_status == "approved" and req.exceptions and not has(me, P.APPROVE_ALL_LEAVE):
            raise PermissionDenied("This request is outside the leave policy, so HR or a Super Admin must approve it: "
                                   + "; ".join(e["message"] for e in req.exceptions))
        s = DecisionSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        note = s.validated_data.get("note", "").strip()
        exceptional = has(me, P.APPROVE_ALL_LEAVE) and me.pk != req.user_id and is_exceptional(me, req)
        if exceptional and not note:
            raise ValidationError({"note": "This is an exceptional decision (policy exception, or it belongs with the manager). Say why."})
        if new_status == "rejected" and not note:
            raise ValidationError({"note": "Tell them why it's rejected."})
        req.status = new_status
        req.approver = me
        req.decided_at = timezone.now()
        req.decision_note = note
        req.override = exceptional
        req.save()
        verb = "approved" if new_status == "approved" else "rejected"
        notify(
            req.user, "leave_decided", f"Your {req.leave_type.name.lower()} was {verb}",
            message=_span(req) + (f" · {note}" if note else ""), link="/leave", actor=me,
        )
        mgr = manager_of(req.user)
        if exceptional and mgr and mgr.pk != me.pk:  # the manager hears when HR decided for them
            notify(mgr, "leave_decided", f"{me.full_name} {verb} {req.user.full_name}'s {req.leave_type.name.lower()}",
                   message=_span(req) + f" · {note}", link="/leave?tab=team", actor=me)
        return Response(self.get_serializer(req).data)

    @action(detail=True, methods=["post"])
    def approve(self, request, pk=None):
        return self._decide(request, LeaveRequest.Status.APPROVED)

    @action(detail=True, methods=["post"])
    def reject(self, request, pk=None):
        return self._decide(request, LeaveRequest.Status.REJECTED)

    @action(detail=True, methods=["post"])
    def cancel(self, request, pk=None):
        req = self.get_object()
        if not self.get_serializer(req).data["can_cancel"]:
            return Response({"detail": "This leave can no longer be cancelled."}, status=400)
        was = req.status
        req.status = LeaveRequest.Status.CANCELLED
        req.cancelled_by, req.cancelled_at = request.user, timezone.now()
        req.save(update_fields=["status", "cancelled_by", "cancelled_at"])
        note = (request.data.get("note") or "").strip()[:255]
        if request.user.pk != req.user_id:
            notify(req.user, "leave_cancelled", f"{request.user.full_name} cancelled your {req.leave_type.name.lower()}",
                   message=_span(req) + (f" · {note}" if note else ""), link="/leave", actor=request.user)
        else:
            told = [req.approver] if was == "approved" and req.approver else routed_to(req) if was == "pending" else []
            for person in told:
                notify(person, "leave_cancelled", f"{req.user.full_name} cancelled their {req.leave_type.name.lower()}",
                       message=_span(req), link="/leave?tab=team", actor=request.user)
        return Response(self.get_serializer(req).data)


class PolicyView(APIView):
    """Company leave policy. Everyone reads it; HR and Super Admins change it."""

    permission_classes = [ReadOnlyOrLeaveAdmin]

    def get(self, request):
        return Response(LeavePolicySerializer(LeavePolicy.current()).data)

    def patch(self, request):
        policy = LeavePolicy.current()
        s = LeavePolicySerializer(policy, data=request.data, partial=True)
        s.is_valid(raise_exception=True)
        s.save(updated_by=request.user)
        return Response(s.data)


class DocumentFileView(APIView):
    """A leave document, by signed link (one person, 6 hours). Owner, their approvers and HR only."""

    permission_classes = [AllowAny]
    authentication_classes = []

    def get(self, request, token):
        try:
            data = signing.loads(token, salt="leave-document", max_age=6 * 3600)
        except signing.BadSignature:
            raise Http404
        doc = LeaveDocument.objects.select_related("request__user").filter(pk=data.get("d")).first()
        viewer = User.objects.filter(pk=data.get("u"), is_active=True).first()
        if not (doc and viewer) or not (viewer.pk == doc.request.user_id or can_approve_leave(viewer, doc.request.user)):
            raise Http404
        try:
            fh = doc.file.open("rb")
        except FileNotFoundError:
            raise Http404
        inline = doc.content_type != "application/octet-stream" and request.GET.get("download") != "1"
        resp = FileResponse(fh, content_type=doc.content_type, as_attachment=not inline, filename=doc.name)
        resp["X-Content-Type-Options"] = "nosniff"
        resp["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox"
        resp["Cache-Control"] = "private, no-store"
        return resp


class BalanceView(APIView):
    def get(self, request):
        year = int(request.query_params.get("year") or timezone.localdate().year)
        user = request.user
        uid = request.query_params.get("user")
        if uid and int(uid) != user.pk:
            other = User.objects.filter(pk=uid).first()
            if not other or not (sees_all_leave(user) or other.pk in report_user_ids(user)):
                raise PermissionDenied("You can't see this person's balance.")
            user = other
        return Response({"year": year, "balances": balances(user, year)})


class WhoIsOffView(APIView):
    """Approved leave overlapping a date range. Visible to everyone (no reasons)."""

    def get(self, request):
        today = timezone.localdate()
        start = request.query_params.get("from") or today.isoformat()
        end = request.query_params.get("to") or (today + timedelta(days=30)).isoformat()
        qs = LeaveRequest.objects.filter(status="approved", start_date__lte=end, end_date__gte=start).select_related(
            "user__employee", "leave_type"
        ).order_by("start_date")
        holidays = Holiday.objects.filter(date__range=(start, end))
        return Response({
            "leaves": WhoIsOffSerializer(qs, many=True).data,
            "holidays": HolidaySerializer(holidays, many=True).data,
        })
