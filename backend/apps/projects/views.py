import re
from collections import defaultdict
from datetime import timedelta
from decimal import Decimal

from django.core import signing
from django.db import transaction
from django.db.models import Count, OuterRef, Q, Subquery, Sum, Value
from django.db.models.functions import Coalesce, Concat, TruncDate
from django.http import FileResponse, Http404, HttpResponse
from django.utils import timezone
from rest_framework import mixins, serializers, status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.parsers import FormParser, JSONParser, MultiPartParser
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.accounts.rbac import P, ROLE_PERMISSIONS, has, is_admin
from apps.employees.models import Department, Employee
from apps.notifications.models import Notification
from apps.notifications.services import notify

from . import services
from .bugs import ensure_bug
from .models import CLOSED, Activity, Attachment, ChecklistItem, Comment, Issue, Project, ProjectModule, Status
from .permissions import CanWorkOnIssues, ProjectPermission, access_for, sees_all_projects, visible_projects
from .serializers import (
    ActivitySerializer, AttachmentSerializer, ChecklistItemSerializer, CommentSerializer, IssueDetailSerializer,
    IssueSerializer, ModuleSerializer, ProjectSerializer, UserMiniSerializer, check_upload, classify,
)

OPEN = ~Q(status__in=CLOSED)


def _n(qs, key):
    """Count of related rows as a subquery, so several counts never multiply each other."""
    return Coalesce(Subquery(qs.order_by().values(key).annotate(c=Count("*")).values("c")[:1]), 0)


def _time_spent():
    from apps.timesheets.models import TimeEntry

    return Coalesce(
        Subquery(TimeEntry.objects.filter(issue=OuterRef("pk")).order_by().values("issue").annotate(m=Sum("minutes")).values("m")[:1]),
        0,
    )


def issue_queryset(user):
    """Issues the user can see, with everything list views show."""
    ref = OuterRef("pk")
    links = Issue.blocked_by.through.objects
    return (
        Issue.objects.filter(project__in=visible_projects(user))
        .select_related("project", "module", "parent", "assignee__employee", "reporter__employee", "bug__qa_owner__employee")
        .prefetch_related("collaborators__employee")
        .annotate(
            comment_count=_n(Comment.objects.filter(issue=ref), "issue"),
            attachment_count=_n(Attachment.objects.filter(issue=ref), "issue"),
            subtask_count=_n(Issue.objects.filter(parent=ref).exclude(status=Status.CANCELLED), "parent"),
            subtask_done=_n(Issue.objects.filter(parent=ref, status=Status.DONE), "parent"),
            checklist_count=_n(ChecklistItem.objects.filter(issue=ref), "issue"),
            checklist_done=_n(ChecklistItem.objects.filter(issue=ref, is_done=True), "issue"),
            open_blockers=_n(links.filter(from_issue=ref).exclude(to_issue__status__in=CLOSED), "from_issue"),
            time_spent=_time_spent(),
            # Who gave it to the current assignee, and when: the latest assignment, else whoever created it.
            assigned_by_name=Subquery(_assignment(ref).annotate(
                n=Concat("actor__first_name", Value(" "), "actor__last_name")).values("n")[:1]),
            assigned_by_id=Subquery(_assignment(ref).values("actor")[:1]),
            assigned_at=Subquery(_assignment(ref).values("created_at")[:1]),
        )
    )


def _assignment(ref):
    return Activity.objects.filter(issue=ref, action__in=["assignee", "created"]).order_by("-created_at", "-id")


def team_user_ids(user) -> set[int]:
    """People a lead looks after: direct reports and members of projects they lead."""
    from apps.employees.access import report_user_ids

    ids = set(report_user_ids(user))
    ids |= set(Project.objects.filter(lead=user, is_archived=False).values_list("members", flat=True))
    ids.discard(None)
    ids.discard(user.pk)
    return ids


def _date_param(request, name):
    from datetime import date

    raw = request.query_params.get(name)
    if not raw:
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        raise ValidationError({name: "Use YYYY-MM-DD."})


# ---------------------------------------------------------------- projects


class ProjectViewSet(viewsets.ModelViewSet):
    serializer_class = ProjectSerializer
    permission_classes = [ProjectPermission]
    filterset_fields = ["is_archived", "status"]
    search_fields = ["key", "name"]
    pagination_class = None

    def get_queryset(self):
        today = timezone.localdate()
        i = "issues__"
        top = Q(issues__parent__isnull=True)
        return (
            Project.objects.filter(pk__in=visible_projects(self.request.user).values("pk"))
            .select_related("lead__employee")
            .prefetch_related("members", "modules")
            .annotate(
                issue_count=Count("issues", distinct=True),
                open_count=Count("issues", filter=~Q(**{f"{i}status__in": CLOSED}), distinct=True),
                done_count=Count("issues", filter=Q(**{f"{i}status": Status.DONE}), distinct=True),
                cancelled_count=Count("issues", filter=Q(**{f"{i}status": Status.CANCELLED}), distinct=True),
                task_count=Count("issues", filter=~Q(**{f"{i}type": Issue.Type.BUG}), distinct=True),
                bug_count=Count("issues", filter=Q(**{f"{i}type": Issue.Type.BUG}), distinct=True),
                open_bug_count=Count("issues", filter=Q(**{f"{i}type": Issue.Type.BUG}) & ~Q(**{f"{i}status__in": CLOSED}), distinct=True),
                overdue_count=Count("issues", filter=~Q(**{f"{i}status__in": CLOSED}) & Q(**{f"{i}due_date__lt": today}), distinct=True),
                top_count=Count("issues", filter=top, distinct=True),
                top_done=Count("issues", filter=top & Q(**{f"{i}status": Status.DONE}), distinct=True),
                top_cancelled=Count("issues", filter=top & Q(**{f"{i}status": Status.CANCELLED}), distinct=True),
            )
        )

    def perform_create(self, serializer):
        project = serializer.save(created_by=self.request.user)
        if project.lead:
            project.members.add(project.lead)

    def perform_update(self, serializer):
        project = serializer.save()
        if project.lead:
            project.members.add(project.lead)

    def destroy(self, request, *args, **kwargs):
        """Archive instead of delete so issue history is kept."""
        project = self.get_object()
        project.is_archived = True
        project.save(update_fields=["is_archived"])
        return Response(status=status.HTTP_204_NO_CONTENT)


class ModuleViewSet(viewsets.ModelViewSet):
    """Modules of a project. Everyone who sees the project reads them; its admins and lead manage them."""

    serializer_class = ModuleSerializer
    permission_classes = [IsAuthenticated]
    pagination_class = None
    filterset_fields = ["project"]

    def get_queryset(self):
        return (
            ProjectModule.objects.filter(project__in=visible_projects(self.request.user))
            .select_related("lead__employee", "project")
            .annotate(issue_count=Count("issues", distinct=True),
                      open_count=Count("issues", filter=~Q(issues__status__in=CLOSED), distinct=True))
        )

    def _check(self, project):
        if not access_for(self.request).can_manage_project(project):
            raise PermissionDenied("Only project admins and the project lead can change modules.")

    def create(self, request, *args, **kwargs):
        project = visible_projects(request.user).filter(pk=request.data.get("project")).first()
        if project is None:
            raise ValidationError({"project": "Choose a project you can see."})
        self._check(project)
        s = self.get_serializer(data=request.data, context={**self.get_serializer_context(), "project": project})
        s.is_valid(raise_exception=True)
        s.save(project=project)
        return Response(s.data, status=status.HTTP_201_CREATED)

    def perform_update(self, serializer):
        self._check(serializer.instance.project)
        serializer.save()

    def perform_destroy(self, instance):
        self._check(instance.project)
        instance.delete()  # issues keep their data; their module just becomes empty


# ---------------------------------------------------------------- issues


class IssueViewSet(viewsets.ModelViewSet):
    serializer_class = IssueSerializer
    permission_classes = [CanWorkOnIssues]
    parser_classes = [JSONParser, MultiPartParser, FormParser]
    filterset_fields = {
        "project": ["exact"], "status": ["exact", "in"], "type": ["exact", "in"], "priority": ["exact", "gte"],
        "assignee": ["exact", "isnull"], "reporter": ["exact"], "module": ["exact", "isnull"], "parent": ["exact", "isnull"],
        "due_date": ["gte", "lte", "isnull"], "start_date": ["gte", "lte"],
    }
    search_fields = ["title", "description", "labels"]
    ordering_fields = ["priority", "updated_at", "created_at", "due_date", "start_date", "number", "title", "status"]

    def get_serializer_class(self):
        return IssueDetailSerializer if self.action != "list" else IssueSerializer

    def get_queryset(self):
        user = self.request.user
        params = self.request.query_params
        qs = issue_queryset(user).order_by("-priority", "-updated_at", "-id")
        key = (params.get("key") or "").strip().upper()
        if m := re.fullmatch(r"BUG-?0*(\d+)", key):
            qs = qs.filter(bug__number=int(m.group(1)))
        elif key and "-" in key:
            pkey, _, num = key.rpartition("-")
            qs = qs.filter(project__key=pkey, number=num if num.isdigit() else 0)
        if params.get("mine") == "1":  # assigned to me or helping
            qs = qs.filter(Q(assignee=user) | Q(collaborators=user)).distinct()
        if params.get("team") == "1":
            qs = qs.filter(assignee_id__in=team_user_ids(user))
        if params.get("collaborator"):
            qs = qs.filter(collaborators=params["collaborator"])
        if params.get("open") == "1":
            qs = qs.filter(OPEN)
        if params.get("overdue") == "1":
            qs = qs.filter(OPEN, due_date__lt=timezone.localdate())
        if params.get("hide_old_closed") == "1":  # boards: finished work drops off after two weeks
            qs = qs.exclude(status__in=CLOSED, resolved_at__lt=timezone.now() - timedelta(days=14))
        if params.get("blocked") == "1":
            qs = qs.filter(OPEN).filter(Q(status=Status.BLOCKED) | Q(open_blockers__gt=0))
        return qs

    # -- create / update

    @transaction.atomic
    def perform_create(self, serializer):
        user = self.request.user
        parent = serializer.validated_data.get("parent")
        extra = {}
        if parent and "module" not in serializer.validated_data:
            extra["module"] = parent.module
        issue = serializer.save(reporter=user, **extra)
        if issue.type == Issue.Type.BUG:
            from .bugs import sync_assignment

            bug = ensure_bug(issue)
            sync_assignment(bug, None, user)
        services.record_new(issue, user)

    @transaction.atomic
    def perform_update(self, serializer):
        before = services.snapshot(serializer.instance)
        issue = serializer.save()
        if issue.type == Issue.Type.BUG and issue.assignee_id != before["issue"].assignee_id:
            from .bugs import sync_assignment

            sync_assignment(ensure_bug(issue), before["issue"].assignee_id, self.request.user)
        services.record_changes(before, issue, self.request.user)

    def perform_destroy(self, instance):
        for att in instance.attachments.all():
            att.file.delete(save=False)
        for sub in instance.subtasks.all():
            for att in sub.attachments.all():
                att.file.delete(save=False)
        instance.delete()

    def _fresh(self, issue):
        """Re-read with annotations so the response matches GET."""
        obj = issue_queryset(self.request.user).get(pk=issue.pk)
        return IssueDetailSerializer(obj, context=self.get_serializer_context()).data

    def create(self, request, *args, **kwargs):
        s = self.get_serializer(data=request.data)
        s.is_valid(raise_exception=True)
        self.perform_create(s)
        return Response(self._fresh(s.instance), status=status.HTTP_201_CREATED)

    def update(self, request, *args, **kwargs):
        partial = kwargs.pop("partial", False)
        s = self.get_serializer(self.get_object(), data=request.data, partial=partial)
        s.is_valid(raise_exception=True)
        self.perform_update(s)
        return Response(self._fresh(s.instance))

    # -- discussion

    @action(detail=True, methods=["get", "post"])
    def comments(self, request, pk=None):
        issue = self.get_object()
        if request.method == "GET":
            return Response(CommentSerializer(issue.comments.select_related("author__employee"), many=True).data)
        s = CommentSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        comment = s.save(issue=issue, author=request.user)
        Activity.objects.create(issue=issue, actor=request.user, action="commented", detail=comment.body[:120])
        for person in services.people_on(issue):
            notify(person, services.verb_for(issue, "commented"), f"{request.user.full_name} commented on {services.label(issue)}",
                   message=comment.body[:200], link=services.link(issue), actor=request.user)
        return Response(CommentSerializer(comment).data, status=status.HTTP_201_CREATED)

    @action(detail=True, methods=["get"])
    def activity(self, request, pk=None):
        issue = self.get_object()
        qs = issue.activity.select_related("actor__employee", "issue__project")[:300]
        return Response(ActivitySerializer(qs, many=True).data)

    # -- collaborators

    @action(detail=True, methods=["post", "delete"])
    def collaborate(self, request, pk=None):
        """Join (POST) or leave (DELETE) an issue as a collaborator."""
        from .permissions import is_assignable

        issue = self.get_object()
        me = request.user
        if request.method == "POST":
            if issue.assignee_id == me.pk:
                raise ValidationError({"detail": "You're the assignee already."})
            if not is_assignable(me, issue.project):
                raise PermissionDenied(f"Join {issue.project.key} first.")
            if not issue.collaborators.filter(pk=me.pk).exists():
                issue.collaborators.add(me)
                Activity.objects.create(issue=issue, actor=me, action="collaborator", detail=f"added {me.full_name}")
                notify(issue.assignee, "issue_updated", f"{me.full_name} is helping on {services.label(issue)}",
                       message=issue.title, link=services.link(issue), actor=me)
        elif issue.collaborators.filter(pk=me.pk).exists():
            issue.collaborators.remove(me)
            Activity.objects.create(issue=issue, actor=me, action="collaborator", detail=f"removed {me.full_name}")
        return Response(self._fresh(issue))

    # -- checklist

    @action(detail=True, methods=["post"])
    def checklist(self, request, pk=None):
        issue = self.get_object()
        if not access_for(request).can_edit_issue(issue):
            raise PermissionDenied("You can't change this issue.")
        s = ChecklistItemSerializer(data=request.data)
        s.is_valid(raise_exception=True)
        last = issue.checklist.order_by("-position").values_list("position", flat=True).first() or 0
        item = s.save(issue=issue, position=last + 1, is_done=False)
        Activity.objects.create(issue=issue, actor=request.user, action="checklist", detail=f"added “{item.text}”"[:255])
        return Response(ChecklistItemSerializer(item).data, status=status.HTTP_201_CREATED)

    # -- attachments

    @action(detail=True, methods=["get", "post"], parser_classes=[MultiPartParser, FormParser])
    def attachments(self, request, pk=None):
        """POST multipart: files (one or many) and an optional caption for all of them."""
        issue = self.get_object()
        if request.method == "GET":
            qs = issue.attachments.select_related("uploaded_by__employee")
            return Response(AttachmentSerializer(qs, many=True, context={"request": request}).data)
        files = request.FILES.getlist("files") or request.FILES.getlist("file")
        if not files:
            raise ValidationError({"files": "Choose at least one file."})
        if len(files) > 20:
            raise ValidationError({"files": "Up to 20 files at a time."})
        created = add_attachments(issue, files, request.user, request.data.get("caption", ""))
        return Response(AttachmentSerializer(created, many=True, context={"request": request}).data, status=status.HTTP_201_CREATED)


def add_attachments(issue, files, user, caption="", notify_people=True):
    errors = []
    for f in files:
        try:
            check_upload(f)
        except serializers.ValidationError as e:
            errors.extend(e.detail)
    if errors:
        raise ValidationError({"files": errors})
    created = []
    for f in files:
        kind, ctype = classify(f.name)
        created.append(Attachment.objects.create(
            issue=issue, file=f, name=f.name[-255:], size=f.size, content_type=ctype, kind=kind,
            caption=caption[:2000], uploaded_by=user,
        ))
    names = ", ".join(a.name for a in created)
    Activity.objects.create(issue=issue, actor=user, action="attachment", detail=f"added {names}"[:255])
    for person in services.people_on(issue) if notify_people else ():
        notify(person, "issue_updated", f"{user.full_name} attached {len(created)} file{'s' if len(created) > 1 else ''} to {services.label(issue)}",
               message=names[:200], link=services.link(issue), actor=user)
    return created


class ChecklistItemViewSet(mixins.UpdateModelMixin, mixins.DestroyModelMixin, viewsets.GenericViewSet):
    serializer_class = ChecklistItemSerializer
    permission_classes = [IsAuthenticated]

    def get_queryset(self):
        return ChecklistItem.objects.filter(issue__project__in=visible_projects(self.request.user)).select_related("issue__project")

    def _check(self, item):
        issue = issue_queryset(self.request.user).get(pk=item.issue_id)
        if not access_for(self.request).can_edit_issue(issue):
            raise PermissionDenied("You can't change this issue.")

    def perform_update(self, serializer):
        item = serializer.instance
        self._check(item)
        was_done = item.is_done
        item = serializer.save()
        if item.is_done != was_done:
            item.done_by, item.done_at = (self.request.user, timezone.now()) if item.is_done else (None, None)
            item.save(update_fields=["done_by", "done_at"])
            Activity.objects.create(issue=item.issue, actor=self.request.user, action="checklist",
                                    detail=f"{'checked' if item.is_done else 'unchecked'} “{item.text}”"[:255])

    def perform_destroy(self, item):
        self._check(item)
        Activity.objects.create(issue=item.issue, actor=self.request.user, action="checklist", detail=f"removed “{item.text}”"[:255])
        item.delete()


class AttachmentViewSet(mixins.RetrieveModelMixin, mixins.UpdateModelMixin, mixins.DestroyModelMixin, viewsets.GenericViewSet):
    """PATCH caption, POST replace/ with a new file, DELETE. Uploader, QA / managers on the project, or its admins."""

    serializer_class = AttachmentSerializer
    permission_classes = [IsAuthenticated]
    parser_classes = [JSONParser, MultiPartParser, FormParser]

    def get_queryset(self):
        return Attachment.objects.filter(issue__project__in=visible_projects(self.request.user)).select_related(
            "issue__project", "uploaded_by__employee")

    def _check(self, att):
        if not access_for(self.request).can_change_attachment(att):
            raise PermissionDenied("Only the person who uploaded this file, QA, managers or the project lead can change it.")

    def update(self, request, *args, **kwargs):
        att = self.get_object()
        self._check(att)
        if "caption" in request.data:
            att.caption = str(request.data["caption"])[:2000]
            att.save(update_fields=["caption", "updated_at"])
            Activity.objects.create(issue=att.issue, actor=request.user, action="attachment", detail=f"described {att.name}"[:255])
        return Response(self.get_serializer(att).data)

    @action(detail=True, methods=["post"], parser_classes=[MultiPartParser, FormParser])
    def replace(self, request, pk=None):
        att = self.get_object()
        self._check(att)
        f = request.FILES.get("file")
        if not f:
            raise ValidationError({"file": "Choose a file."})
        try:
            check_upload(f)
        except serializers.ValidationError as e:
            raise ValidationError({"file": e.detail})
        old_name = att.name
        att.file.delete(save=False)
        att.kind, att.content_type = classify(f.name)
        att.file, att.name, att.size = f, f.name[-255:], f.size
        att.save()
        Activity.objects.create(issue=att.issue, actor=request.user, action="attachment", detail=f"replaced {old_name} with {att.name}"[:255])
        return Response(self.get_serializer(att).data)

    def perform_destroy(self, att):
        self._check(att)
        Activity.objects.create(issue=att.issue, actor=self.request.user, action="attachment", detail=f"removed {att.name}"[:255])
        att.file.delete(save=False)
        att.delete()


class AttachmentFileView(APIView):
    """
    Serves an attachment from private storage. The link is signed for one user and expires after
    a few hours; the user must still be active and still able to see the issue. Images, videos,
    PDFs and text open in the browser; everything else downloads. Supports byte ranges for video.
    """

    permission_classes = [AllowAny]
    authentication_classes = []
    MAX_AGE = 6 * 3600

    def get(self, request, token):
        try:
            data = signing.loads(token, salt="attachment", max_age=self.MAX_AGE)
        except signing.BadSignature:
            raise Http404
        att = Attachment.objects.select_related("issue").filter(pk=data.get("a")).first()
        user = User.objects.filter(pk=data.get("u"), is_active=True).first()
        if not (att and user) or not visible_projects(user).filter(pk=att.issue.project_id).exists():
            raise Http404
        try:
            fh = att.file.open("rb")
        except FileNotFoundError:
            raise Http404
        inline = att.content_type != "application/octet-stream" and request.GET.get("download") != "1"
        size = att.file.size
        rng = re.match(r"bytes=(\d*)-(\d*)", request.headers.get("Range", ""))
        if rng and inline and att.kind == Attachment.Kind.VIDEO and (rng.group(1) or rng.group(2)):
            start = int(rng.group(1)) if rng.group(1) else max(size - int(rng.group(2)), 0)
            end = min(int(rng.group(2)), size - 1) if rng.group(1) and rng.group(2) else size - 1
            if start >= size:
                fh.close()
                resp = HttpResponse(status=416)
                resp["Content-Range"] = f"bytes */{size}"
                return resp
            fh.seek(start)
            body = fh.read(min(end - start + 1, 8 * 1024 * 1024))
            fh.close()
            resp = HttpResponse(body, status=206, content_type=att.content_type)
            resp["Content-Range"] = f"bytes {start}-{start + len(body) - 1}/{size}"
            resp["Content-Length"] = str(len(body))
        else:
            resp = FileResponse(fh, content_type=att.content_type, as_attachment=not inline, filename=att.name)
        resp["Accept-Ranges"] = "bytes"
        resp["X-Content-Type-Options"] = "nosniff"
        resp["Content-Security-Policy"] = "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox"
        resp["Cache-Control"] = "private, max-age=3600"
        if inline:
            resp["Content-Disposition"] = f'inline; filename="{att.name}"'
        return resp


class CommentViewSet(mixins.DestroyModelMixin, viewsets.GenericViewSet):
    permission_classes = [CanWorkOnIssues]
    serializer_class = CommentSerializer

    def get_queryset(self):
        return Comment.objects.filter(issue__project__in=visible_projects(self.request.user))


# ---------------------------------------------------------------- personal workspace


class WorkspaceView(APIView):
    """
    The signed-in person's own numbers for the developer workspace. Only ever about request.user:
    their assigned tasks and bugs (in projects they can still see), their time and their leave.
    """

    def get(self, request):
        from apps.leave.models import LeaveRequest
        from apps.leave.services import balances
        from apps.timesheets.models import TimeEntry, Timesheet, week_start

        from .bugs import S

        user = request.user
        today = timezone.localdate()
        week_end = today + timedelta(days=6 - today.weekday())
        mine = Issue.objects.filter(project__in=visible_projects(user), assignee=user)
        tasks = mine.exclude(type=Issue.Type.BUG)
        bugs = mine.filter(type=Issue.Type.BUG)
        t = tasks.aggregate(
            total=Count("id"),
            pending=Count("id", filter=Q(status__in=[Status.BACKLOG, Status.TODO])),
            in_progress=Count("id", filter=Q(status__in=[Status.IN_PROGRESS, Status.IN_REVIEW])),
            blocked=Count("id", filter=Q(status=Status.BLOCKED)),
            completed=Count("id", filter=Q(status=Status.DONE)),
            completed_this_week=Count("id", filter=Q(status=Status.DONE, resolved_at__date__gte=week_start(today))),
        )
        b = bugs.aggregate(
            assigned=Count("id", filter=Q(bug__status__in=[S.OPEN, S.ASSIGNED, S.IN_PROGRESS, S.REOPENED])),
            reopened=Count("id", filter=Q(bug__status=S.REOPENED)),
            awaiting_qa=Count("id", filter=Q(bug__status__in=[S.FIXED, S.UNDER_QA])),
            critical=Count("id", filter=Q(bug__severity="critical") & OPEN),
            overdue=Count("id", filter=OPEN & Q(due_date__lt=today)),
        )
        ws = week_start(today)
        sheet = Timesheet.objects.filter(user=user, week_start=ws).first()
        bal = balances(user, today.year)
        return Response({
            "tasks": t,
            "bugs": b,
            "overdue": tasks.filter(OPEN, due_date__lt=today).count(),
            "due_this_week": tasks.filter(OPEN, due_date__gte=today, due_date__lte=week_end).count(),
            "week_end": week_end.isoformat(),
            "time": {
                "week_start": ws.isoformat(),
                "week_minutes": TimeEntry.objects.filter(user=user, date__gte=ws, date__lte=today).aggregate(m=Sum("minutes"))["m"] or 0,
                "today_minutes": TimeEntry.objects.filter(user=user, date=today).aggregate(m=Sum("minutes"))["m"] or 0,
                "week_status": sheet.status if sheet else "draft",
                "rejected_weeks": Timesheet.objects.filter(user=user, status=Timesheet.Status.REJECTED).count(),
            },
            "leave": {
                "left": sum(x["remaining"] for x in bal if x["is_paid"] and x["remaining"] is not None),
                "pending": LeaveRequest.objects.filter(user=user, status="pending").count(),
            },
            "unread": Notification.objects.filter(recipient=user, is_read=False).count(),
        })


# ---------------------------------------------------------------- workload


def can_view_workload(user) -> bool:
    return is_admin(user) or has(user, P.MANAGE_ALL_PROJECTS) or bool(team_user_ids(user))


class WorkloadView(APIView):
    """
    Per person: open work by stage, overdue, completed in the period and estimated vs actual hours.
    Admins and project admins see everyone; managers and project leads see their reports and the
    members of projects they lead (and themselves).
    GET ?project=&from=&to= (period defaults to the last 30 days)
    """

    def get(self, request):
        from apps.timesheets.models import TimeEntry

        user = request.user
        if not can_view_workload(user):
            raise PermissionDenied("Workload is for admins, managers and project leads.")
        today = timezone.localdate()
        start = _date_param(request, "from") or today - timedelta(days=29)
        end = _date_param(request, "to") or today

        workers = [r for r, perms in ROLE_PERMISSIONS.items() if P.WORK_ON_ISSUES in perms]
        people = User.objects.filter(is_active=True, role__in=workers).select_related("employee", "employee__department")
        if not (is_admin(user) or has(user, P.MANAGE_ALL_PROJECTS)):
            people = people.filter(pk__in=team_user_ids(user) | {user.pk})

        issues = Issue.objects.filter(project__in=visible_projects(user), assignee__in=people)
        project = request.query_params.get("project")
        if project:
            issues = issues.filter(project_id=project)
            people = people.filter(Q(projects=project) | Q(led_projects=project) | Q(assigned_issues__project=project)).distinct()

        rows = {
            r["assignee"]: r for r in issues.values("assignee").order_by().annotate(
                open=Count("id", filter=OPEN),
                pending=Count("id", filter=Q(status__in=[Status.BACKLOG, Status.TODO])),
                in_progress=Count("id", filter=Q(status__in=[Status.IN_PROGRESS, Status.IN_REVIEW])),
                blocked=Count("id", filter=Q(status=Status.BLOCKED)),
                overdue=Count("id", filter=OPEN & Q(due_date__lt=today)),
                completed=Count("id", filter=Q(status=Status.DONE, resolved_at__date__range=(start, end))),
                open_estimate=Sum("estimate_hours", filter=OPEN),
                completed_estimate=Sum("estimate_hours", filter=Q(status=Status.DONE, resolved_at__date__range=(start, end))),
                bugs_open=Count("id", filter=OPEN & Q(type=Issue.Type.BUG)),
            )
        }
        completed_ids = issues.filter(status=Status.DONE, resolved_at__date__range=(start, end)).values("pk")
        actual_on_completed = dict(
            TimeEntry.objects.filter(issue__in=completed_ids).values("issue__assignee").order_by()
            .annotate(m=Sum("minutes")).values_list("issue__assignee", "m")
        )
        logged = TimeEntry.objects.filter(user__in=people, date__range=(start, end), issue__isnull=False)
        if project:
            logged = logged.filter(project_id=project)
        logged = dict(logged.values("user").order_by().annotate(m=Sum("minutes")).values_list("user", "m"))

        def hours(v):
            return float(round(Decimal(v or 0), 1))

        result = []
        for person in people:
            r = rows.get(person.pk, {})
            result.append({
                "user": UserMiniSerializer(person).data,
                "designation": getattr(getattr(person, "employee", None), "designation", ""),
                "open": r.get("open", 0), "pending": r.get("pending", 0), "in_progress": r.get("in_progress", 0),
                "blocked": r.get("blocked", 0), "overdue": r.get("overdue", 0), "completed": r.get("completed", 0),
                "bugs_open": r.get("bugs_open", 0),
                "open_estimate_hours": hours(r.get("open_estimate")),
                "completed_estimate_hours": hours(r.get("completed_estimate")),
                "completed_actual_hours": round((actual_on_completed.get(person.pk) or 0) / 60, 1),
                "logged_hours": round((logged.get(person.pk) or 0) / 60, 1),
            })
        result.sort(key=lambda x: (-x["open"], -x["overdue"], x["user"]["full_name"]))
        totals = {k: sum(r[k] for r in result) for k in ("open", "pending", "in_progress", "blocked", "overdue", "completed", "bugs_open")}
        totals.update({k: round(sum(r[k] for r in result), 1) for k in (
            "open_estimate_hours", "completed_estimate_hours", "completed_actual_hours", "logged_hours")})
        return Response({"range": {"from": start.isoformat(), "to": end.isoformat()}, "totals": totals, "people": result})


class PeopleView(APIView):
    """Active users for pickers. ?assignable_to=<project id> narrows to people an issue there can go to."""

    def get(self, request):
        qs = User.objects.filter(is_active=True).select_related("employee").order_by("first_name")
        pid = request.query_params.get("assignable_to")
        if pid:
            if not pid.isdigit():
                return Response({"detail": "assignable_to must be a project id."}, status=400)
            project = visible_projects(request.user).filter(pk=pid).first()
            if project is None:
                return Response([])
            from apps.accounts.rbac import ROLE_PERMISSIONS

            roles = [r for r, perms in ROLE_PERMISSIONS.items() if P.WORK_ON_ISSUES in perms]
            qs = qs.filter(Q(projects=project) | Q(led_projects=project), role__in=roles).distinct()
        return Response(UserMiniSerializer(qs, many=True).data)


def _on_leave_today(current, today):
    from apps.leave.models import LeaveRequest

    away = set(LeaveRequest.objects.filter(status="approved", start_date__lte=today, end_date__gte=today).values_list("user_id", flat=True))
    away |= set(current.filter(status=Employee.Status.ON_LEAVE).values_list("user_id", flat=True))
    return len(away)


class DashboardView(APIView):
    """Everything the dashboard needs in one request."""

    def get(self, request):
        user = request.user
        today = timezone.localdate()
        projects_qs = visible_projects(user).filter(is_archived=False)
        issues = Issue.objects.filter(project__in=projects_qs)
        # The headline counts are tasks (the Tasks tab); bugs have their own count and their own tab.
        tasks = issues.exclude(type=Issue.Type.BUG)

        totals = tasks.aggregate(
            total=Count("id"),
            open=Count("id", filter=OPEN),
            todo=Count("id", filter=Q(status=Issue.Status.TODO)),
            in_progress=Count("id", filter=Q(status=Issue.Status.IN_PROGRESS)),
            in_review=Count("id", filter=Q(status=Issue.Status.IN_REVIEW)),
            done=Count("id", filter=Q(status=Issue.Status.DONE)),
            overdue=Count("id", filter=OPEN & Q(due_date__lt=today)),
            unassigned=Count("id", filter=OPEN & Q(assignee__isnull=True)),
            done_this_week=Count("id", filter=Q(status=Issue.Status.DONE, resolved_at__date__gte=today - timedelta(days=6))),
            blocked=Count("id", filter=Q(status=Issue.Status.BLOCKED)),
            backlog=Count("id", filter=Q(status=Issue.Status.BACKLOG)),
        )
        totals.update(
            bugs_open=issues.filter(OPEN, type=Issue.Type.BUG).count(),
            # Same as the "My tasks" list: assigned to me or helping as a collaborator.
            mine_open=tasks.filter(OPEN).filter(Q(assignee=user) | Q(collaborators=user)).distinct().count(),
            projects=projects_qs.count(),
            employees=Employee.objects.exclude(status=Employee.Status.RESIGNED).count(),
            departments=Department.objects.count(),
            unread=Notification.objects.filter(recipient=user, is_read=False).count(),
        )

        def grouped(field, choices):
            counts = dict(issues.values_list(field).annotate(c=Count("id")).order_by())
            return [{"key": k, "label": str(label), "count": counts.get(k, 0)} for k, label in choices]

        # Created vs resolved over the last 14 days
        start = today - timedelta(days=13)
        created = dict(issues.filter(created_at__date__gte=start).annotate(d=TruncDate("created_at"))
                       .values_list("d").annotate(c=Count("id")).order_by())
        resolved = dict(issues.filter(status=Issue.Status.DONE, resolved_at__date__gte=start).annotate(d=TruncDate("resolved_at"))
                        .values_list("d").annotate(c=Count("id")).order_by())
        trend = [
            {"date": (d := start + timedelta(days=i)).isoformat(), "created": created.get(d, 0), "resolved": resolved.get(d, 0)}
            for i in range(14)
        ]

        projects = [
            {"id": p.id, "key": p.key, "name": p.name, "color": p.color, "open": p.open, "done": p.done}
            for p in Project.objects.filter(pk__in=projects_qs.values("pk")).annotate(
                open=Count("issues", filter=~Q(issues__status__in=CLOSED)),
                done=Count("issues", filter=Q(issues__status=Issue.Status.DONE)),
            ).order_by("-open")[:6]
        ]

        workload = [
            {"user": UserMiniSerializer(u).data, "open": u.open}
            for u in User.objects.filter(is_active=True).select_related("employee").annotate(
                open=Count("assigned_issues", filter=~Q(assigned_issues__status__in=CLOSED)
                           & Q(assigned_issues__project__in=projects_qs)),
            ).filter(open__gt=0).order_by("-open")[:8]
        ]

        base = issue_queryset(user).filter(project__in=projects_qs)
        my_issues = base.filter(OPEN).filter(Q(assignee=user) | Q(collaborators=user)).distinct().order_by("-priority", "due_date")[:6]
        due_soon = base.filter(OPEN, due_date__isnull=False, due_date__lte=today + timedelta(days=7)).order_by("due_date")[:6]
        activity = Activity.objects.filter(issue__project__in=projects_qs).select_related("actor__employee", "issue__project")[:7]

        return Response({
            "scope": "all" if sees_all_projects(user) else "member",
            "me": self._me(user, today),
            "people": self._people(today) if has(user, P.MANAGE_EMPLOYEES) else None,
            "totals": totals,
            "by_status": grouped("status", Issue.Status.choices),
            "by_priority": grouped("priority", Issue.Priority.choices),
            "by_type": grouped("type", Issue.Type.choices),
            "trend": trend,
            "projects": projects,
            "workload": workload,
            "my_issues": IssueSerializer(my_issues, many=True, context={"request": request}).data,
            "due_soon": IssueSerializer(due_soon, many=True, context={"request": request}).data,
            "activity": ActivitySerializer(activity, many=True).data,
        })

    @staticmethod
    def _me(user, today):
        """Personal strip: hours this week, leave left, things waiting for my approval."""
        from apps.employees.access import can_approve_leave, can_approve_time, report_user_ids, sees_all_leave
        from apps.leave.models import LeaveRequest
        from apps.leave.services import balances
        from apps.timesheets.models import TimeEntry, Timesheet, week_start

        ws = week_start(today)
        sheet = Timesheet.objects.filter(user=user, week_start=ws).first()
        bal = balances(user, today.year)
        reports = report_user_ids(user)
        leave_q = LeaveRequest.objects.filter(status="pending").exclude(user=user)
        if not sees_all_leave(user):
            leave_q = leave_q.filter(user_id__in=reports)
        time_q = Timesheet.objects.filter(status="submitted").exclude(user=user).select_related("user")
        return {
            "week_minutes": TimeEntry.objects.filter(user=user, date__gte=ws, date__lte=today).aggregate(m=Sum("minutes"))["m"] or 0,
            "week_status": sheet.status if sheet else "draft",
            "leave_left": sum(b["remaining"] for b in bal if b["is_paid"] and b["remaining"] is not None),
            "my_pending_leave": LeaveRequest.objects.filter(user=user, status="pending").count(),
            "approvals": {
                "leave": sum(1 for r in leave_q.select_related("user") if can_approve_leave(user, r.user)),
                "time": sum(1 for t in time_q if can_approve_time(user, t.user)),
            },
            "next_leave": next((
                {"start_date": r.start_date.isoformat(), "end_date": r.end_date.isoformat(), "type": r.leave_type.name}
                for r in LeaveRequest.objects.filter(user=user, status="approved", end_date__gte=today).select_related("leave_type").order_by("start_date")[:1]
            ), None),
        }

    @staticmethod
    def _people(today):
        """HR view: headcount, joiners and department breakdown."""
        current = Employee.objects.exclude(status=Employee.Status.RESIGNED).select_related("user", "department")

        def mini(e):
            return {
                "id": e.id, "name": e.user.full_name, "designation": e.designation,
                "department": e.department.name, "join_date": e.join_date.isoformat(),
                "photo": e.photo.url if e.photo else None,
            }

        return {
            "headcount": current.count(),
            "active": current.filter(status=Employee.Status.ACTIVE).count(),
            "on_leave": _on_leave_today(current, today),
            "joined_30d": current.filter(join_date__gt=today - timedelta(days=30), join_date__lte=today).count(),
            "upcoming": current.filter(join_date__gt=today).count(),
            "pending_invites": current.filter(user__password__startswith="!").count(),
            "by_department": [
                {"id": d.id, "name": d.name, "count": d.n}
                for d in Department.objects.annotate(
                    n=Count("employees", filter=~Q(employees__status=Employee.Status.RESIGNED))
                ).order_by("-n", "name")
            ],
            "recent_joiners": [mini(e) for e in current.filter(join_date__lte=today).order_by("-join_date", "-id")[:6]],
            "upcoming_joiners": [mini(e) for e in current.filter(join_date__gt=today).order_by("join_date")[:6]],
        }
