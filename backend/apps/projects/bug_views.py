"""
QA bug endpoints. A bug is an Issue (type Bug) plus its Bug record, and uses the same id.

    GET  /api/bugs/                 list with QA filters (severity, environment, platform, state, qa, developer…)
    POST /api/bugs/                 register a bug (JSON or multipart with files)
    GET  /api/bugs/{id}/            the issue with full bug details
    PATCH /api/bugs/{id}/           edit issue and QA fields (not the status)
    POST /api/bugs/{id}/transition/ {to, comment?, fix_details?, duplicate_of?}
    GET  /api/bugs/dashboard/?as=qa|developer
    GET  /api/bugs/report/?from&to&project
"""
from collections import defaultdict
from datetime import timedelta

from django.db import transaction
from django.db.models import Case, Count, IntegerField, Q, Value, When
from django.utils import timezone
from rest_framework import mixins, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.accounts.rbac import P, REPORTS, has
from apps.notifications.services import notify

from . import services
from .bugs import CLOSED_STATES, OPEN_STATES, Roles, S, ensure_bug, sync_assignment, transition
from .models import Activity, Bug, Issue
from .permissions import CanWorkOnIssues, access_for, visible_projects
from .serializers import BugSerializer, IssueDetailSerializer, IssueSerializer, UserMiniSerializer
from .views import _date_param, add_attachments, issue_queryset

SEVERITY_RANK = Case(
    When(bug__severity="critical", then=Value(4)), When(bug__severity="major", then=Value(3)),
    When(bug__severity="minor", then=Value(2)), default=Value(1), output_field=IntegerField(),
)
BUG_FIELDS = set(BugSerializer.Meta.fields) - set(BugSerializer.Meta.read_only_fields) - {
    "code", "status_display", "severity_display", "environment_display", "platform_display", "qa_owner_detail",
    "duplicate_of_code", "duplicate_of_issue", "duplicates", "allowed_moves",
}
ISSUE_FIELDS = {"project", "module", "title", "description", "priority", "assignee", "due_date", "start_date", "labels",
                "collaborators", "related", "blocked_by", "estimate_hours", "parent"}


def _plain(data):
    """QueryDict → dict, keeping lists for many-valued fields."""
    if hasattr(data, "getlist"):
        out = {}
        for k in data.keys():
            values = data.getlist(k)
            out[k] = values if k in ("collaborators", "related", "blocked_by") else values[-1]
        return out
    return dict(data)


class BugViewSet(mixins.ListModelMixin, mixins.RetrieveModelMixin, mixins.CreateModelMixin, mixins.UpdateModelMixin,
                 viewsets.GenericViewSet):
    permission_classes = [CanWorkOnIssues]
    parser_classes = [JSONParser, MultiPartParser, FormParser]
    search_fields = ["title", "description", "labels", "bug__steps_to_reproduce", "bug__actual_result"]
    ordering_fields = ["priority", "updated_at", "created_at", "due_date", "number", "severity_rank"]
    filterset_fields = {
        "project": ["exact"], "module": ["exact"], "priority": ["exact", "gte"], "assignee": ["exact", "isnull"],
        "reporter": ["exact"],
    }

    def get_serializer_class(self):
        return IssueSerializer if self.action == "list" else IssueDetailSerializer

    def get_queryset(self):
        user = self.request.user
        p = self.request.query_params
        qs = (issue_queryset(user).filter(type=Issue.Type.BUG, bug__isnull=False)
              .select_related("bug__qa_owner__employee", "bug__duplicate_of")
              .annotate(severity_rank=SEVERITY_RANK).order_by("-severity_rank", "-priority", "-updated_at"))
        multi = {"state": "bug__status__in", "severity": "bug__severity__in", "environment": "bug__environment__in",
                 "platform": "bug__platform__in"}
        for param, lookup in multi.items():
            if p.get(param):
                qs = qs.filter(**{lookup: p[param].split(",")})
        if p.get("qa"):
            qs = qs.filter(bug__qa_owner=p["qa"])
        if p.get("open") == "1":
            qs = qs.filter(bug__status__in=OPEN_STATES)
        if p.get("overdue") == "1":
            qs = qs.filter(bug__status__in=OPEN_STATES, due_date__lt=timezone.localdate())
        if p.get("reopened") == "1":
            qs = qs.filter(bug__reopen_count__gt=0)
        if p.get("mine") == "1":
            qs = qs.filter(Q(assignee=user) | Q(bug__qa_owner=user) | Q(reporter=user)).distinct()
        key = (p.get("key") or "").strip().upper()
        if key:
            digits = key.removeprefix("BUG").lstrip("-0")
            if key.startswith("BUG") and digits.isdigit():
                qs = qs.filter(bug__number=int(digits))
            elif "-" in key:
                pkey, _, num = key.rpartition("-")
                qs = qs.filter(project__key=pkey, number=num if num.isdigit() else 0)
        return qs

    def _fresh(self, pk):
        return IssueDetailSerializer(self.get_queryset().get(pk=pk), context=self.get_serializer_context()).data

    @transaction.atomic
    def create(self, request, *args, **kwargs):
        user = request.user
        data = _plain(request.data)
        issue_data = {k: v for k, v in data.items() if k in ISSUE_FIELDS}
        issue_data["type"] = Issue.Type.BUG
        bug_data = {k: v for k, v in data.items() if k in BUG_FIELDS}
        if not bug_data.get("qa_owner") and has(user, P.VERIFY_BUGS):
            bug_data["qa_owner"] = user.pk  # QA who reports it owns the testing unless they pick someone
        for d in (issue_data, bug_data):  # blank form fields mean "not set"
            for k in [k for k, v in d.items() if v == "" and k not in ("title", "description", "labels")]:
                d.pop(k)

        issue_s = IssueSerializer(data=issue_data, context=self.get_serializer_context())
        bug_s = BugSerializer(data=bug_data, context=self.get_serializer_context())
        ok_issue, ok_bug = issue_s.is_valid(), bug_s.is_valid()
        if not (ok_issue and ok_bug):
            raise ValidationError({**(issue_s.errors if not ok_issue else {}), **(bug_s.errors if not ok_bug else {})})
        for field in ("steps_to_reproduce", "actual_result"):
            if not str(bug_data.get(field, "")).strip():
                raise ValidationError({field: "QA needs this to reproduce and verify the bug."})

        issue = issue_s.save(reporter=user, status=Issue.Status.TODO)
        bug = bug_s.save(issue=issue)
        sync_assignment(bug, None, user)
        files = request.FILES.getlist("files")
        services.record_new(issue, user)
        if files:
            add_attachments(issue, files, user, data.get("caption", ""), notify_people=False)  # part of the report
        if bug.qa_owner and bug.qa_owner != user:
            notify(bug.qa_owner, "bug_status_changed", f"{bug.code} was reported for you to test",
                   message=issue.title, link=services.link(issue), actor=user)
        return Response(self._fresh(issue.pk), status=status.HTTP_201_CREATED)

    @transaction.atomic
    def update(self, request, *args, **kwargs):
        issue = self.get_object()
        bug = ensure_bug(issue)
        acc = access_for(request)
        if not acc.can_edit_issue(issue):
            raise PermissionDenied("You can't change this bug.")
        data = _plain(request.data)
        if "status" in data or "type" in data:
            raise ValidationError({"status": "Use the bug actions to change status."})
        bug_data = {k: v for k, v in data.items() if k in BUG_FIELDS}
        issue_data = {k: v for k, v in data.items() if k in ISSUE_FIELDS}
        if "qa_owner" in bug_data and str(bug_data["qa_owner"] or "") != str(bug.qa_owner_id or ""):
            if not (has(request.user, P.VERIFY_BUGS) or has(request.user, P.MANAGE_ISSUES)):
                raise PermissionDenied("Only QA and managers can change who tests a bug.")
        bug_before = Bug.objects.get(pk=bug.pk)
        before = services.snapshot(issue)
        issue_s = IssueSerializer(issue, data=issue_data, partial=True, context=self.get_serializer_context())
        bug_s = BugSerializer(bug, data=bug_data, partial=True, context=self.get_serializer_context())
        ok_issue, ok_bug = issue_s.is_valid(), bug_s.is_valid()
        if not (ok_issue and ok_bug):
            raise ValidationError({**(issue_s.errors if not ok_issue else {}), **(bug_s.errors if not ok_bug else {})})
        issue = issue_s.save()
        bug_s.save()
        issue.refresh_from_db()
        sync_assignment(issue.bug, before["issue"].assignee_id, request.user)
        services.record_changes(before, issue, request.user, bug_before=bug_before)
        return Response(self._fresh(issue.pk))

    @action(detail=True, methods=["post"])
    def transition(self, request, pk=None):
        issue = self.get_object()
        bug = ensure_bug(issue)
        dup = None
        if request.data.get("duplicate_of"):
            # "BUG-12", "bug12" or "12" all mean bug number 12
            raw = str(request.data["duplicate_of"]).strip().upper().removeprefix("BUG").lstrip("-")
            dup = Bug.objects.filter(issue__project__in=visible_projects(request.user),
                                     number=int(raw) if raw.isdigit() else -1).select_related("issue").first()
            if dup is None:
                raise ValidationError({"duplicate_of": "No bug with that ID that you can see."})
        transition(bug, request.data.get("to", ""), request.user, access_for(request),
                   comment=request.data.get("comment", ""), fix_details=request.data.get("fix_details", ""), duplicate_of=dup)
        return Response(self._fresh(issue.pk))

    @action(detail=True, methods=["get"])
    def reassignments(self, request, pk=None):
        issue = self.get_object()
        rows = issue.activity.filter(action__in=["assignee", "QA engineer"]).select_related("actor__employee").order_by("created_at")
        return Response([
            {"id": a.id, "role": "developer" if a.action == "assignee" else "qa", "to": a.detail,
             "by": a.actor.full_name if a.actor else None, "at": a.created_at} for a in rows
        ])


def _bugs_in_scope(user, project=None):
    qs = Bug.objects.filter(issue__project__in=visible_projects(user), issue__project__is_archived=False)
    if project:
        qs = qs.filter(issue__project_id=project)
    return qs


def _card(b: Bug):
    i = b.issue
    return {
        "id": i.id, "code": b.code, "key": i.key, "title": i.title, "status": b.status, "status_display": b.get_status_display(),
        "severity": b.severity, "priority": i.priority, "due_date": i.due_date, "project_key": i.project.key,
        "project_color": i.project.color, "module": i.module.name if i.module else None, "reopen_count": b.reopen_count,
        "assignee": UserMiniSerializer(i.assignee).data if i.assignee else None,
        "qa_owner": UserMiniSerializer(b.qa_owner).data if b.qa_owner else None,
        "is_overdue": i.is_overdue, "updated_at": i.updated_at,
    }


def _avg_days(pairs):
    days = [(end - start).total_seconds() / 86400 for start, end in pairs if start and end]
    return round(sum(days) / len(days), 1) if days else None


class BugDashboardView(APIView):
    """?as=qa (my testing queue) or ?as=developer (bugs on my plate). Defaults by role."""

    def get(self, request):
        user = request.user
        if not has(user, P.WORK_ON_ISSUES) and not has(user, P.SEE_ALL_PROJECTS):
            raise PermissionDenied("You don't work on bugs.")
        view = request.query_params.get("as") or ("qa" if has(user, P.VERIFY_BUGS) else "developer")
        today = timezone.localdate()
        month = today.replace(day=1)
        scope = _bugs_in_scope(user, request.query_params.get("project")).select_related(
            "issue__project", "issue__module", "issue__assignee__employee", "qa_owner__employee")
        open_q = Q(status__in=OPEN_STATES)
        rank = {"critical": 0, "major": 1, "minor": 2, "trivial": 3}

        def cards(qs, n=8):
            return [_card(b) for b in sorted(qs[:200], key=lambda b: (rank[b.severity], -b.issue.priority, b.issue.due_date or today + timedelta(days=999)))[:n]]

        team = {
            "open": scope.filter(open_q).count(),
            "critical_open": scope.filter(open_q, severity="critical").count(),
            "overdue": scope.filter(open_q, issue__due_date__lt=today).count(),
            "ready_for_qa": scope.filter(status__in=[S.FIXED, S.UNDER_QA]).count(),
            "reopened": scope.filter(status=S.REOPENED).count(),
            "closed_this_month": scope.filter(status=S.VERIFIED, closed_at__date__gte=month).count(),
        }
        if view == "qa":
            mine = scope.filter(Q(qa_owner=user) | Q(qa_owner__isnull=True, issue__reporter=user))
            data = {
                "as": "qa",
                "counts": {
                    "to_test": mine.filter(status=S.FIXED).count(),
                    "testing": mine.filter(status=S.UNDER_QA).count(),
                    "reported_open": scope.filter(open_q, issue__reporter=user).count(),
                    "reopened_by_me": Activity.objects.filter(actor=user, action="bug status", detail__endswith="→ Reopened",
                                                              created_at__date__gte=month).count(),
                    "verified_this_month": Activity.objects.filter(actor=user, action="bug status", detail__endswith="→ Verified – Closed",
                                                                   created_at__date__gte=month).count(),
                    "unowned_ready": scope.filter(status=S.FIXED, qa_owner__isnull=True).count(),
                },
                "lists": {
                    "to_test": cards(mine.filter(status__in=[S.FIXED, S.UNDER_QA])),
                    "unowned_ready": cards(scope.filter(status=S.FIXED, qa_owner__isnull=True)),
                    "reported_open": cards(scope.filter(open_q, issue__reporter=user).exclude(status__in=[S.FIXED, S.UNDER_QA])),
                    "critical": cards(scope.filter(open_q, severity="critical")),
                },
            }
        else:
            mine = scope.filter(issue__assignee=user)
            fixed = mine.filter(fixed_at__isnull=False).values_list("issue__created_at", "fixed_at")
            data = {
                "as": "developer",
                "counts": {
                    "to_start": mine.filter(status__in=[S.OPEN, S.ASSIGNED, S.REOPENED]).count(),
                    "in_progress": mine.filter(status=S.IN_PROGRESS).count(),
                    "with_qa": mine.filter(status__in=[S.FIXED, S.UNDER_QA]).count(),
                    "reopened": mine.filter(status=S.REOPENED).count(),
                    "critical": mine.filter(open_q, severity="critical").count(),
                    "overdue": mine.filter(open_q, issue__due_date__lt=today).count(),
                    "fixed_this_month": mine.filter(fixed_at__date__gte=month).count(),
                    "avg_fix_days": _avg_days(fixed),
                },
                "lists": {
                    "to_start": cards(mine.filter(status__in=[S.OPEN, S.ASSIGNED, S.REOPENED])),
                    "in_progress": cards(mine.filter(status=S.IN_PROGRESS)),
                    "with_qa": cards(mine.filter(status__in=[S.FIXED, S.UNDER_QA])),
                },
            }
        data["team"] = team
        return Response(data)


def can_see_bug_reports(user) -> bool:
    return bool(user and user.is_authenticated and user.role in REPORTS["bugs"])


class BugReportView(APIView):
    """Developer-wise and QA-wise numbers, resolution time, reopen counts and trends by project and module."""

    def get(self, request):
        user = request.user
        if not can_see_bug_reports(user):
            raise PermissionDenied("Bug reports are for QA, managers and admins.")
        today = timezone.localdate()
        start = _date_param(request, "from") or today - timedelta(days=89)
        end = _date_param(request, "to") or today
        scope = _bugs_in_scope(user, request.query_params.get("project")).select_related(
            "issue__project", "issue__module", "issue__assignee__employee", "issue__reporter__employee", "qa_owner__employee")
        reported = scope.filter(issue__created_at__date__range=(start, end))
        closed = scope.filter(status=S.VERIFIED, closed_at__date__range=(start, end))
        moves = Activity.objects.filter(issue__bug__in=scope, action="bug status", created_at__date__range=(start, end))
        open_q = Q(status__in=OPEN_STATES)

        users = {}

        def mini(u):
            if u is None:
                return None
            users.setdefault(u.pk, UserMiniSerializer(u).data)
            return u.pk

        dev = defaultdict(lambda: {"assigned": 0, "fixed": 0, "verified": 0, "reopened": 0, "open": 0, "fix_pairs": []})
        for b in scope:
            uid = mini(b.issue.assignee)
            if uid is None:
                continue
            row = dev[uid]
            if start <= timezone.localdate(b.issue.created_at) <= end:
                row["assigned"] += 1
            if b.fixed_at and start <= timezone.localdate(b.fixed_at) <= end:
                row["fixed"] += 1
                row["fix_pairs"].append((b.issue.created_at, b.fixed_at))
            if b.status == S.VERIFIED and b.closed_at and start <= timezone.localdate(b.closed_at) <= end:
                row["verified"] += 1
            if b.status in OPEN_STATES:
                row["open"] += 1
        for m in moves.filter(detail__endswith="→ Reopened").select_related("issue__assignee__employee"):
            if m.issue.assignee_id:
                mini(m.issue.assignee)
                dev[m.issue.assignee_id]["reopened"] += 1

        qa = defaultdict(lambda: {"reported": 0, "verified": 0, "reopened": 0, "rejected_by_dev": 0, "waiting": 0})
        for b in reported:
            if (uid := mini(b.issue.reporter)) is not None:
                qa[uid]["reported"] += 1
                if b.status in (S.REJECTED, S.CANNOT_REPRODUCE):
                    qa[uid]["rejected_by_dev"] += 1
        for m in moves.select_related("actor__employee"):
            if m.actor and m.detail.endswith("→ Verified – Closed"):
                qa[mini(m.actor)]["verified"] += 1
            elif m.actor and m.detail.endswith("→ Reopened"):
                qa[mini(m.actor)]["reopened"] += 1
        for b in scope.filter(status__in=[S.FIXED, S.UNDER_QA], qa_owner__isnull=False):
            qa[mini(b.qa_owner)]["waiting"] += 1
        workers = {u.pk for u in User.objects.filter(pk__in=list(qa)) if has(u, P.VERIFY_BUGS)}

        weeks = {}
        d = start - timedelta(days=start.weekday())
        while d <= end:
            weeks[d] = {"week": d.isoformat(), "reported": 0, "closed": 0}
            d += timedelta(days=7)

        def week_of(dt):
            day = timezone.localdate(dt)
            return day - timedelta(days=day.weekday())

        for b in reported:
            weeks[week_of(b.issue.created_at)]["reported"] += 1
        for b in closed:
            weeks[week_of(b.closed_at)]["closed"] += 1

        def grouped(key):
            out = defaultdict(lambda: {"reported": 0, "closed": 0, "open": 0, "critical_open": 0})
            for b in reported:
                out[key(b)]["reported"] += 1
            for b in closed:
                out[key(b)]["closed"] += 1
            for b in scope.filter(open_q):
                out[key(b)]["open"] += 1
                if b.severity == "critical":
                    out[key(b)]["critical_open"] += 1
            return out

        by_project = grouped(lambda b: (b.issue.project.key, b.issue.project.name, b.issue.project.color))
        by_module = grouped(lambda b: (b.issue.project.key, b.issue.module.name if b.issue.module else "No module"))

        return Response({
            "range": {"from": start.isoformat(), "to": end.isoformat()},
            "totals": {
                "reported": reported.count(),
                "closed": closed.count(),
                "open": scope.filter(open_q).count(),
                "critical_open": scope.filter(open_q, severity="critical").count(),
                "overdue": scope.filter(open_q, issue__due_date__lt=today).count(),
                "reopened": moves.filter(detail__endswith="→ Reopened").count(),
                "reopen_rate": round(100 * reported.filter(reopen_count__gt=0).count() / reported.count()) if reported.count() else 0,
                "avg_resolution_days": _avg_days(closed.values_list("issue__created_at", "closed_at")),
                "avg_fix_days": _avg_days(scope.filter(fixed_at__date__range=(start, end)).values_list("issue__created_at", "fixed_at")),
            },
            "by_severity": [{"key": k, "label": str(lbl), "open": scope.filter(open_q, severity=k).count(),
                             "reported": reported.filter(severity=k).count()} for k, lbl in Bug.Severity.choices],
            "by_status": [{"key": k, "label": str(lbl), "count": scope.filter(status=k).count()} for k, lbl in Bug.State.choices],
            "by_environment": [{"key": k, "label": str(lbl), "count": reported.filter(environment=k).count()} for k, lbl in Bug.Environment.choices],
            "trend": list(weeks.values()),
            "by_project": sorted([{"key": k[0], "name": k[1], "color": k[2], **v} for k, v in by_project.items()], key=lambda r: -r["reported"]),
            "by_module": sorted([{"project": k[0], "module": k[1], **v} for k, v in by_module.items()], key=lambda r: (-r["open"], -r["reported"]))[:20],
            "by_developer": sorted([
                {"user": users[uid], **{k: v for k, v in r.items() if k != "fix_pairs"}, "avg_fix_days": _avg_days(r["fix_pairs"])}
                for uid, r in dev.items()
            ], key=lambda r: (-r["fixed"], -r["open"])),
            "by_qa": sorted([{"user": users[uid], **r} for uid, r in qa.items() if uid in workers],
                            key=lambda r: (-r["reported"], -r["verified"])),
        })
