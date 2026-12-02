"""
Who can see and change which projects and issues.

Role permissions come from apps/accounts/rbac.py; this file adds the relationships:

- Visible projects (read):  every project with SEE_ALL_PROJECTS; otherwise projects the user is a
  member or lead of, plus projects a direct report works on (so managers can follow their team).
- Workable projects (write): every project with MANAGE_ALL_PROJECTS; otherwise member / lead
  projects, plus direct reports' projects for roles with MANAGE_ISSUES (managers).
  Seeing a project is not enough to change it: HR reads every project but only works in its own.
- Issues: anyone with WORK_ON_ISSUES creates and comments in workable projects and edits issues
  they are assigned to, collaborate on or reported, or that are still unassigned (to pick them up).
  MANAGE_ISSUES (project admin, manager, QA) edits and assigns any issue there. Assignees and
  collaborators must be active project members who can work on issues.
- Project settings (details, members, modules, workflow): project admins and the project's lead.
- Bugs add their own lifecycle rules on top: see bugs.py.
"""
from django.db.models import Q
from rest_framework.permissions import SAFE_METHODS, IsAuthenticated

from apps.accounts.rbac import P, has


def can_manage_projects(user) -> bool:
    """Create projects and manage any project."""
    return has(user, P.MANAGE_ALL_PROJECTS)


def sees_all_projects(user) -> bool:
    return has(user, P.SEE_ALL_PROJECTS)


def _own_projects_q(user, with_reports: bool) -> Q:
    q = Q(members=user) | Q(lead=user)
    if with_reports:
        from apps.employees.access import report_user_ids

        reports = report_user_ids(user)
        if reports:
            q |= Q(members__in=reports)
    return q


def visible_projects(user):
    from .models import Project

    if sees_all_projects(user):
        return Project.objects.all()
    return Project.objects.filter(_own_projects_q(user, with_reports=True)).distinct()


def workable_projects(user):
    from .models import Project

    if not has(user, P.WORK_ON_ISSUES):
        return Project.objects.none()
    if can_manage_projects(user):
        return Project.objects.all()
    return Project.objects.filter(_own_projects_q(user, with_reports=has(user, P.MANAGE_ISSUES))).distinct()


class Access:
    """Per-request cache of a user's project access, so list endpoints don't query per row."""

    def __init__(self, user):
        self.user = user
        self._workable = None

    @property
    def workable_ids(self) -> set[int]:
        if self._workable is None:
            self._workable = set(workable_projects(self.user).values_list("pk", flat=True))
        return self._workable

    def can_work_in(self, project_id) -> bool:
        return project_id in self.workable_ids

    def can_manage_project(self, project) -> bool:
        return can_manage_projects(self.user) or (project.lead_id == self.user.pk and has(self.user, P.WORK_ON_ISSUES))

    def can_edit_issue(self, issue) -> bool:
        if not self.can_work_in(issue.project_id):
            return False
        # Unassigned issues are open to anyone on the project, so a developer can pick one up.
        return (
            has(self.user, P.MANAGE_ISSUES) or issue.assignee_id in (None, self.user.pk)
            or issue.reporter_id == self.user.pk or self.is_collaborator(issue)
        )

    def is_collaborator(self, issue) -> bool:
        # collaborators are prefetched on list and detail querysets
        return any(u.pk == self.user.pk for u in issue.collaborators.all())

    def can_assign_to_others(self, project_id) -> bool:
        return has(self.user, P.MANAGE_ISSUES) and self.can_work_in(project_id)

    def can_delete_issue(self, issue) -> bool:
        return self.can_manage_project(issue.project) or (
            issue.reporter_id == self.user.pk and self.can_work_in(issue.project_id)
        )

    def can_comment(self, issue) -> bool:
        return self.can_work_in(issue.project_id)

    def can_change_attachment(self, attachment) -> bool:
        """Replace, re-caption or remove a file: whoever uploaded it, QA / managers on the project, or its admins."""
        issue = attachment.issue
        if not self.can_work_in(issue.project_id):
            return False
        return attachment.uploaded_by_id == self.user.pk or has(self.user, P.MANAGE_ISSUES) or self.can_manage_project(issue.project)

    def issue_permissions(self, issue) -> dict:
        edit = self.can_edit_issue(issue)
        return {
            "edit": edit,
            "assign": edit and self.can_assign_to_others(issue.project_id),
            "delete": self.can_delete_issue(issue),
            "comment": self.can_comment(issue),
            "verify": has(self.user, P.VERIFY_BUGS) and self.can_work_in(issue.project_id),
            "moderate": self.can_manage_project(issue.project),
            "collaborate": self.can_comment(issue),
            # Workflow rules can be bypassed by project admins and the lead (to fix mistakes).
            "override_workflow": self.can_manage_project(issue.project),
        }


def access_for(request) -> Access:
    """One Access per request."""
    acc = getattr(request, "_project_access", None)
    if acc is None or acc.user.pk != request.user.pk:
        acc = Access(request.user)
        request._project_access = acc
    return acc


def is_assignable(user, project) -> bool:
    """Issues can only go to active people on the project who can work on issues."""
    if not (user.is_active and has(user, P.WORK_ON_ISSUES)):
        return False
    return project.lead_id == user.pk or project.members.filter(pk=user.pk).exists()


class ProjectPermission(IsAuthenticated):
    message = "Only project admins and the project lead can change this project."

    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        if request.method in SAFE_METHODS:
            return True
        if view.action == "create":
            return can_manage_projects(request.user)
        return True  # update / archive: checked per project below

    def has_object_permission(self, request, view, obj):
        return request.method in SAFE_METHODS or access_for(request).can_manage_project(obj)


class CanWorkOnIssues(IsAuthenticated):
    """Viewers and roles without WORK_ON_ISSUES are read-only; edits are checked per issue."""

    message = "You can't change this issue."

    def has_permission(self, request, view):
        if not super().has_permission(request, view):
            return False
        return request.method in SAFE_METHODS or has(request.user, P.WORK_ON_ISSUES)

    def has_object_permission(self, request, view, obj):
        if request.method in SAFE_METHODS:
            return True
        acc = access_for(request)
        if hasattr(obj, "author_id"):  # a comment
            return obj.author_id == request.user.pk or acc.can_manage_project(obj.issue.project)
        action = getattr(view, "action", None)
        if action in ("comments", "attachments", "subtasks", "collaborate", "transition"):
            return acc.can_comment(obj)  # finer checks happen inside these actions
        if action == "destroy":
            return acc.can_delete_issue(obj)
        return acc.can_edit_issue(obj)
