import mimetypes
import os

from django.conf import settings
from django.core import signing
from django.urls import reverse
from rest_framework import serializers
from rest_framework.exceptions import PermissionDenied

from apps.accounts.models import User

from .models import CLOSED, STATUS_ORDER, Activity, Attachment, Bug, ChecklistItem, Comment, Issue, Project, ProjectModule, Status


def _access(context):
    from .permissions import access_for

    request = context.get("request")
    return access_for(request) if request else None


class UserMiniSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(read_only=True)
    photo = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ["id", "full_name", "email", "photo"]

    def get_photo(self, obj):
        emp = getattr(obj, "employee", None)
        return emp.photo.url if emp and emp.photo else None


# ---------------------------------------------------------------- projects


class ModuleSerializer(serializers.ModelSerializer):
    lead_detail = UserMiniSerializer(source="lead", read_only=True)
    open_count = serializers.IntegerField(read_only=True, default=0)
    issue_count = serializers.IntegerField(read_only=True, default=0)

    class Meta:
        model = ProjectModule
        fields = ["id", "project", "name", "description", "lead", "lead_detail", "issue_count", "open_count"]
        read_only_fields = ["project"]

    def validate_name(self, value):
        value = value.strip()
        project = self.instance.project if self.instance else self.context.get("project")
        clash = ProjectModule.objects.filter(project=project, name__iexact=value)
        if self.instance:
            clash = clash.exclude(pk=self.instance.pk)
        if clash.exists():
            raise serializers.ValidationError("This project already has a module with that name.")
        return value


class ProjectSerializer(serializers.ModelSerializer):
    lead_detail = UserMiniSerializer(source="lead", read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    issue_count = serializers.IntegerField(read_only=True, default=0)
    open_count = serializers.IntegerField(read_only=True, default=0)
    done_count = serializers.IntegerField(read_only=True, default=0)
    cancelled_count = serializers.IntegerField(read_only=True, default=0)
    task_count = serializers.IntegerField(read_only=True, default=0)
    bug_count = serializers.IntegerField(read_only=True, default=0)
    open_bug_count = serializers.IntegerField(read_only=True, default=0)
    overdue_count = serializers.IntegerField(read_only=True, default=0)
    progress = serializers.SerializerMethodField(help_text="Completed ÷ (all − cancelled), top-level issues only")
    is_overdue = serializers.SerializerMethodField()
    member_count = serializers.SerializerMethodField()
    modules = serializers.SerializerMethodField()
    can_manage = serializers.SerializerMethodField()
    can_work = serializers.SerializerMethodField()

    class Meta:
        model = Project
        fields = [
            "id", "key", "name", "description", "color", "lead", "lead_detail", "members", "member_count",
            "status", "status_display", "priority", "start_date", "target_date", "workflow", "is_archived",
            "issue_count", "open_count", "done_count", "cancelled_count", "task_count", "bug_count", "open_bug_count",
            "overdue_count", "progress", "is_overdue", "modules", "created_at", "can_manage", "can_work",
        ]
        read_only_fields = ["created_at"]

    def get_progress(self, obj):
        total = (getattr(obj, "top_count", 0) or 0) - (getattr(obj, "top_cancelled", 0) or 0)
        return round((getattr(obj, "top_done", 0) or 0) * 100 / total) if total > 0 else 0

    def get_is_overdue(self, obj):
        from django.utils import timezone

        return bool(obj.target_date and obj.status not in ("completed", "cancelled") and obj.target_date < timezone.localdate())

    def get_member_count(self, obj):
        return len(obj.members.all())

    def get_modules(self, obj):
        return [{"id": m.id, "name": m.name} for m in obj.modules.all()]

    def get_can_manage(self, obj):
        acc = _access(self.context)
        return bool(acc and acc.can_manage_project(obj))

    def get_can_work(self, obj):
        acc = _access(self.context)
        return bool(acc and acc.can_work_in(obj.pk))

    def to_internal_value(self, data):
        if isinstance(data.get("key"), str):
            data = data.copy()  # works for dict and QueryDict
            data["key"] = data["key"].strip().upper()
        return super().to_internal_value(data)

    def validate_key(self, value):
        if self.instance and self.instance.key != value and self.instance.issues.exists():
            raise serializers.ValidationError("The key can't change once the project has issues.")
        return value

    def validate_workflow(self, value):
        if not isinstance(value, dict):
            raise serializers.ValidationError("Send {statuses: [...], transitions: {...}}.")
        statuses = value.get("statuses") or []
        if not isinstance(statuses, list) or any(s not in STATUS_ORDER for s in statuses):
            raise serializers.ValidationError("Unknown status in the workflow.")
        statuses = [s for s in STATUS_ORDER if s in statuses]
        if Status.DONE not in statuses:
            raise serializers.ValidationError("Completed can't be switched off: work has to be able to finish.")
        if not [s for s in statuses if s not in CLOSED]:
            raise serializers.ValidationError("Keep at least one open status, such as To Do.")
        transitions = value.get("transitions") or {}
        if not isinstance(transitions, dict):
            raise serializers.ValidationError("Transitions must map a status to the statuses it may move to.")
        clean = {}
        for src, targets in transitions.items():
            if src not in statuses or not isinstance(targets, list):
                continue
            targets = [t for t in STATUS_ORDER if t in targets and t in statuses and t != src]
            if not targets:
                raise serializers.ValidationError(f"{Status(src).label} needs at least one way out.")
            clean[src] = targets
        if self.instance:
            dropped = [s for s in self.instance.enabled_statuses if s not in statuses]
            stuck = {s: n for s in dropped if (n := self.instance.issues.filter(status=s).exclude(type=Issue.Type.BUG).count())}
            if stuck:
                names = ", ".join(f"{n} in {Status(s).label}" for s, n in stuck.items())
                raise serializers.ValidationError(f"Move these tasks first: {names}.")
        return {"statuses": statuses, "transitions": clean}

    def validate(self, attrs):
        start = attrs.get("start_date", getattr(self.instance, "start_date", None))
        target = attrs.get("target_date", getattr(self.instance, "target_date", None))
        if start and target and target < start:
            raise serializers.ValidationError({"target_date": "The expected completion date is before the start date."})
        return attrs


# ---------------------------------------------------------------- attachments


INLINE_TYPES = {
    ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp",
    ".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".m4v": "video/mp4",
    ".txt": "text/plain", ".log": "text/plain", ".json": "text/plain", ".har": "text/plain", ".csv": "text/plain",
    ".pdf": "application/pdf",
}


def classify(filename: str) -> tuple[str, str]:
    """(kind, content type we serve it as). SVG and HTML are downloads only: they can run scripts."""
    ext = os.path.splitext(filename)[1].lower()
    ctype = INLINE_TYPES.get(ext)
    if ctype is None:
        return Attachment.Kind.FILE, "application/octet-stream"
    if ctype.startswith("image/"):
        return Attachment.Kind.IMAGE, ctype
    if ctype.startswith("video/"):
        return Attachment.Kind.VIDEO, ctype
    if ctype == "text/plain":
        return Attachment.Kind.LOG, ctype
    return Attachment.Kind.FILE, ctype


def _looks_like(ctype: str, head: bytes) -> bool:
    """Does the file start with the signature of the type its name claims? (Only for types shown inline.)"""
    if ctype == "image/png":
        return head.startswith(b"\x89PNG\r\n\x1a\n") or head.startswith(b"\x89PNG")
    if ctype == "image/jpeg":
        return head.startswith(b"\xff\xd8\xff")
    if ctype == "image/gif":
        return head[:6] in (b"GIF87a", b"GIF89a")
    if ctype == "image/webp":
        return head[:4] == b"RIFF" and head[8:12] == b"WEBP"
    if ctype in ("video/mp4", "video/quicktime"):
        return head[4:8] in (b"ftyp", b"moov", b"mdat", b"free", b"wide", b"skip")
    if ctype == "video/webm":
        return head.startswith(b"\x1a\x45\xdf\xa3")
    if ctype == "application/pdf":
        return b"%PDF-" in head[:1024]
    return True  # text and downloads: served as text/plain or as an attachment, never interpreted


def check_upload(f):
    kind, ctype = classify(f.name)
    limit = settings.ATTACHMENT_VIDEO_MAX_MB if kind == Attachment.Kind.VIDEO else settings.ATTACHMENT_MAX_MB
    if f.size > limit * 1024 * 1024:
        raise serializers.ValidationError(f"{f.name} is {f.size / 1048576:.1f} MB; the limit is {limit} MB.")
    if f.size == 0:
        raise serializers.ValidationError(f"{f.name} is empty.")
    # Shown inline (images, video, PDF): the content must really be that type, not HTML or a script renamed.
    head = f.read(1024)
    f.seek(0)
    if not _looks_like(ctype, head):
        raise serializers.ValidationError(f"{f.name} isn't a real {os.path.splitext(f.name)[1].lstrip('.').upper()} file.")


def file_token(attachment, user) -> str:
    return signing.dumps({"a": attachment.pk, "u": user.pk, "v": int(attachment.updated_at.timestamp())}, salt="attachment")


class AttachmentSerializer(serializers.ModelSerializer):
    uploaded_by_detail = UserMiniSerializer(source="uploaded_by", read_only=True)
    url = serializers.SerializerMethodField(help_text="Signed link, valid for a few hours, for <img>/<video> and downloads")
    can_change = serializers.SerializerMethodField()

    class Meta:
        model = Attachment
        fields = ["id", "name", "size", "content_type", "kind", "caption", "uploaded_by_detail", "created_at", "updated_at", "url", "can_change"]

    def get_url(self, obj):
        request = self.context.get("request")
        if not request:
            return None
        return reverse("attachment-file", args=[file_token(obj, request.user)])

    def get_can_change(self, obj):
        acc = _access(self.context)
        return bool(acc and acc.can_change_attachment(obj))


# ---------------------------------------------------------------- issues


class IssueMiniSerializer(serializers.ModelSerializer):
    key = serializers.CharField(read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    assignee_detail = UserMiniSerializer(source="assignee", read_only=True)
    bug_code = serializers.SerializerMethodField()

    class Meta:
        model = Issue
        fields = ["id", "key", "title", "type", "status", "status_display", "priority", "due_date", "assignee_detail", "project", "bug_code"]

    def get_bug_code(self, obj):
        bug = getattr(obj, "bug", None) if obj.type == Issue.Type.BUG else None
        return bug.code if bug else None


class BugBriefSerializer(serializers.ModelSerializer):
    code = serializers.CharField(read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    qa_owner_detail = UserMiniSerializer(source="qa_owner", read_only=True)

    class Meta:
        model = Bug
        fields = ["code", "status", "status_display", "severity", "environment", "platform", "reopen_count", "qa_owner_detail"]


class IssueSerializer(serializers.ModelSerializer):
    key = serializers.CharField(read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    project_key = serializers.CharField(source="project.key", read_only=True)
    project_name = serializers.CharField(source="project.name", read_only=True)
    project_color = serializers.CharField(source="project.color", read_only=True)
    module_name = serializers.CharField(source="module.name", read_only=True, default=None)
    parent_key = serializers.SerializerMethodField()
    assignee_detail = UserMiniSerializer(source="assignee", read_only=True)
    reporter_detail = UserMiniSerializer(source="reporter", read_only=True)
    collaborators = serializers.PrimaryKeyRelatedField(many=True, required=False, queryset=User.objects.all())
    collaborators_detail = UserMiniSerializer(source="collaborators", many=True, read_only=True)
    blocked_by = serializers.PrimaryKeyRelatedField(many=True, required=False, queryset=Issue.objects.all())
    related = serializers.PrimaryKeyRelatedField(many=True, required=False, queryset=Issue.objects.all())
    comment_count = serializers.IntegerField(read_only=True, default=0)
    attachment_count = serializers.IntegerField(read_only=True, default=0)
    time_spent = serializers.IntegerField(read_only=True, default=0, help_text="Minutes logged")
    subtask_count = serializers.IntegerField(read_only=True, default=0)
    subtask_done = serializers.IntegerField(read_only=True, default=0)
    checklist_count = serializers.IntegerField(read_only=True, default=0)
    checklist_done = serializers.IntegerField(read_only=True, default=0)
    open_blockers = serializers.IntegerField(read_only=True, default=0)
    assigned_by_id = serializers.IntegerField(read_only=True, default=None)
    assigned_by_name = serializers.CharField(read_only=True, default=None)
    assigned_at = serializers.DateTimeField(read_only=True, default=None)
    progress = serializers.SerializerMethodField(help_text="0–100 from subtasks, else checklist; null when neither")
    is_overdue = serializers.BooleanField(read_only=True)
    bug = serializers.SerializerMethodField()
    permissions = serializers.SerializerMethodField(help_text="What the current user may do with this issue")

    class Meta:
        model = Issue
        fields = [
            "id", "key", "number", "project", "project_key", "project_name", "project_color",
            "title", "description", "type", "status", "status_display", "priority", "module", "module_name",
            "parent", "parent_key", "assignee", "assignee_detail", "reporter_detail", "collaborators", "collaborators_detail",
            "blocked_by", "related", "start_date", "due_date", "estimate_hours", "story_points", "labels",
            "comment_count", "attachment_count", "time_spent", "subtask_count", "subtask_done", "checklist_count", "checklist_done",
            "open_blockers", "assigned_by_id", "assigned_by_name", "assigned_at", "progress", "is_overdue", "bug", "created_at", "updated_at", "resolved_at", "permissions",
        ]
        read_only_fields = ["number", "created_at", "updated_at", "resolved_at"]

    # -- read

    def get_parent_key(self, obj):
        return f"{obj.project.key}-{obj.parent.number}" if obj.parent_id else None

    def get_progress(self, obj):
        if obj.status == Status.DONE:
            return 100
        if getattr(obj, "subtask_count", 0):
            return round(obj.subtask_done * 100 / obj.subtask_count)
        if getattr(obj, "checklist_count", 0):
            return round(obj.checklist_done * 100 / obj.checklist_count)
        return None

    def get_bug(self, obj):
        bug = getattr(obj, "bug", None) if obj.type == Issue.Type.BUG else None
        return BugBriefSerializer(bug).data if bug else None

    def get_permissions(self, obj):
        acc = _access(self.context)
        return acc.issue_permissions(obj) if acc else None

    # -- write

    def validate_project(self, value):
        acc = _access(self.context)
        if self.instance and value != self.instance.project:
            raise serializers.ValidationError("Issues can't move between projects.")
        if acc and not acc.can_work_in(value.pk):
            raise serializers.ValidationError("You can't add issues to this project. Ask to be added as a member.")
        if value.is_archived:
            raise serializers.ValidationError("This project is archived.")
        return value

    def validate_estimate_hours(self, value):
        if value is not None and value < 0:
            raise serializers.ValidationError("Can't be negative.")
        return value

    def validate(self, attrs):
        from .permissions import is_assignable

        acc = _access(self.context)
        request = self.context.get("request")
        inst = self.instance
        project = attrs.get("project") or inst.project

        # Type: bugs have their own record and lifecycle, so an issue can't switch in or out of being a bug.
        if inst and "type" in attrs and attrs["type"] != inst.type and Issue.Type.BUG in (attrs["type"], inst.type):
            raise serializers.ValidationError({"type": "An issue can't change to or from a bug. Report a new bug instead."})

        # Status: bugs follow the QA lifecycle; tasks follow the project's workflow.
        if "status" in attrs and (not inst or attrs["status"] != inst.status):
            is_bug = (inst.type if inst else attrs.get("type")) == Issue.Type.BUG
            if inst and is_bug:
                raise serializers.ValidationError({"status": "Bugs move through the QA workflow. Use the bug actions."})
            if not is_bug:
                to = attrs["status"]
                if to not in project.enabled_statuses:
                    raise serializers.ValidationError({"status": f"{project.key} doesn't use the {Status(to).label} status."})
                allowed = project.allowed_moves(inst.status) if inst else None
                if allowed is not None and to not in allowed and not (acc and acc.can_manage_project(project)):
                    raise serializers.ValidationError(
                        {"status": f"In {project.key}, {inst.get_status_display()} can only move to "
                                   f"{', '.join(Status(s).label for s in allowed)}."})
        elif not inst and "status" not in attrs and attrs.get("type") != Issue.Type.BUG:
            attrs["status"] = project.default_status

        module = attrs.get("module")
        if module is not None and module.project_id != project.pk:
            raise serializers.ValidationError({"module": "That module belongs to another project."})

        if "parent" in attrs and attrs["parent"] is not None:
            parent = attrs["parent"]
            if parent.project_id != project.pk:
                raise serializers.ValidationError({"parent": "A subtask must be in the same project."})
            if parent.parent_id:
                raise serializers.ValidationError({"parent": "Subtasks can't have their own subtasks. Use a checklist instead."})
            if inst and (parent.pk == inst.pk or inst.subtasks.exists()):
                raise serializers.ValidationError({"parent": "This issue has subtasks, so it can't become a subtask."})

        start = attrs.get("start_date", getattr(inst, "start_date", None))
        due = attrs.get("due_date", getattr(inst, "due_date", None))
        if start and due and due < start:
            raise serializers.ValidationError({"due_date": "The due date is before the start date."})

        if request is None:
            return attrs

        # Assignee: one responsible person, on the project.
        if "assignee" in attrs:
            assignee, before = attrs["assignee"], inst.assignee if inst else None
            if assignee != before:
                if assignee is not None and not is_assignable(assignee, project):
                    raise serializers.ValidationError(
                        {"assignee": f"{assignee.full_name} isn't a member of {project.key}. Add them to the project first."})
                others = {assignee, before} - {None, request.user}
                if others and not acc.can_assign_to_others(project.pk):
                    raise PermissionDenied("Only project admins, managers and QA can assign issues to other people.")

        # Collaborators: people helping the assignee. Anyone may add or remove themselves.
        if "collaborators" in attrs:
            new, old = set(attrs["collaborators"]), set(inst.collaborators.all()) if inst else set()
            for person in new - old:
                if not is_assignable(person, project):
                    raise serializers.ValidationError({"collaborators": f"{person.full_name} isn't a member of {project.key}."})
            changed = (new ^ old) - {request.user}
            if changed and not acc.can_assign_to_others(project.pk):
                raise PermissionDenied("Only project admins, managers and QA can add other people as collaborators.")
            assignee = attrs.get("assignee", inst.assignee if inst else None)
            attrs["collaborators"] = [u for u in new if u != assignee]

        if "blocked_by" in attrs:
            from .permissions import visible_projects

            visible = set(visible_projects(request.user).values_list("pk", flat=True))
            for blocker in attrs["blocked_by"]:
                if blocker.project_id not in visible:
                    raise serializers.ValidationError({"blocked_by": "You can't see one of those issues."})
                if inst and blocker.pk == inst.pk:
                    raise serializers.ValidationError({"blocked_by": "An issue can't depend on itself."})
                if inst and _depends_on(blocker, inst):
                    raise serializers.ValidationError(
                        {"blocked_by": f"{blocker.key} already waits on {inst.key}, so that would be a loop."})
        if "related" in attrs and inst:
            attrs["related"] = [r for r in attrs["related"] if r.pk != inst.pk]
        return attrs


def _depends_on(issue, target, limit=500) -> bool:
    """True if `issue` (transitively) waits on `target`."""
    seen, frontier = set(), {issue.pk}
    while frontier and len(seen) < limit:
        if target.pk in frontier:
            return True
        seen |= frontier
        frontier = set(Issue.blocked_by.through.objects.filter(from_issue_id__in=frontier).values_list("to_issue_id", flat=True)) - seen
    return False


class ChecklistItemSerializer(serializers.ModelSerializer):
    done_by_name = serializers.CharField(source="done_by.full_name", read_only=True, default=None)

    class Meta:
        model = ChecklistItem
        fields = ["id", "text", "is_done", "position", "done_by_name", "done_at"]
        read_only_fields = ["done_at"]


class BugSerializer(serializers.ModelSerializer):
    code = serializers.CharField(read_only=True)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    severity_display = serializers.CharField(source="get_severity_display", read_only=True)
    environment_display = serializers.CharField(source="get_environment_display", read_only=True)
    platform_display = serializers.CharField(source="get_platform_display", read_only=True)
    qa_owner_detail = UserMiniSerializer(source="qa_owner", read_only=True)
    duplicate_of_code = serializers.CharField(source="duplicate_of.code", read_only=True, default=None)
    duplicate_of_issue = serializers.IntegerField(source="duplicate_of.issue_id", read_only=True, default=None)
    duplicates = serializers.SerializerMethodField()
    allowed_moves = serializers.SerializerMethodField(help_text="Statuses the current user may move this bug to")

    class Meta:
        model = Bug
        fields = [
            "code", "number", "status", "status_display", "severity", "severity_display", "environment", "environment_display",
            "platform", "platform_display", "browser", "browser_version", "device", "os",
            "steps_to_reproduce", "expected_result", "actual_result", "qa_owner", "qa_owner_detail", "reported_on",
            "fix_details", "duplicate_of", "duplicate_of_code", "duplicate_of_issue", "duplicates", "reopen_count",
            "fixed_at", "closed_at", "allowed_moves",
        ]
        read_only_fields = ["number", "status", "fix_details", "duplicate_of", "reopen_count", "fixed_at", "closed_at"]

    def get_duplicates(self, obj):
        return [{"code": d.code, "issue": d.issue_id} for d in obj.duplicates.all()]

    def get_allowed_moves(self, obj):
        from .bugs import Roles

        acc = _access(self.context)
        return Roles(acc.user, obj, acc).allowed() if acc else []

    def validate_qa_owner(self, value):
        from apps.accounts.rbac import P, has

        if value is not None and not (value.is_active and has(value, P.VERIFY_BUGS)):
            raise serializers.ValidationError(f"{value.full_name} isn't in QA.")
        return value


class IssueDetailSerializer(IssueSerializer):
    """One issue with everything its page shows."""

    parent_detail = IssueMiniSerializer(source="parent", read_only=True)
    subtasks = serializers.SerializerMethodField()
    checklist = ChecklistItemSerializer(many=True, read_only=True)
    blocked_by_detail = IssueMiniSerializer(source="blocked_by", many=True, read_only=True)
    blocks_detail = IssueMiniSerializer(source="blocks", many=True, read_only=True)
    related_detail = IssueMiniSerializer(source="related", many=True, read_only=True)
    attachments = serializers.SerializerMethodField()
    bug = serializers.SerializerMethodField()

    class Meta(IssueSerializer.Meta):
        fields = IssueSerializer.Meta.fields + [
            "parent_detail", "subtasks", "checklist", "blocked_by_detail", "blocks_detail", "related_detail", "attachments",
        ]

    def get_subtasks(self, obj):
        qs = obj.subtasks.select_related("project", "assignee__employee", "bug").order_by("number")
        return IssueMiniSerializer(qs, many=True).data

    def get_attachments(self, obj):
        return AttachmentSerializer(obj.attachments.select_related("uploaded_by__employee"), many=True, context=self.context).data

    def get_bug(self, obj):
        bug = getattr(obj, "bug", None) if obj.type == Issue.Type.BUG else None
        return BugSerializer(bug, context=self.context).data if bug else None


class CommentSerializer(serializers.ModelSerializer):
    author_detail = UserMiniSerializer(source="author", read_only=True)

    class Meta:
        model = Comment
        fields = ["id", "body", "author_detail", "created_at"]
        read_only_fields = ["created_at"]


class ActivitySerializer(serializers.ModelSerializer):
    actor_detail = UserMiniSerializer(source="actor", read_only=True)
    issue_key = serializers.CharField(source="issue.key", read_only=True)
    issue_id = serializers.IntegerField(source="issue.id", read_only=True)
    issue_title = serializers.CharField(source="issue.title", read_only=True)

    class Meta:
        model = Activity
        fields = ["id", "action", "detail", "actor_detail", "issue_id", "issue_key", "issue_title", "created_at"]


def guess_type(name):  # kept for callers that want a browser-ish type for display
    return mimetypes.guess_type(name)[0] or "application/octet-stream"
