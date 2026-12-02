"""
QA bug lifecycle: which moves exist, who may make them, and what each one needs.

    Open ─assign→ Assigned ─dev→ In Progress ─dev + fix details→ Fixed – Ready for QA
                                                                     │ QA
                                                                     ▼
              Reopened ←─QA + reason── Under QA Testing ─QA→ Verified – Closed
                                                       (not the developer who fixed it)
    Rejected / Duplicate / Cannot Reproduce: developer, QA or a manager, with a reason.
    Anything closed can be reopened by QA or the person who reported it.

The issue's task status follows the bug status (TASK_STATUS) so bugs still appear on boards,
workload and overdue lists. The task status of a bug can't be changed directly.
"""
from django.db import transaction
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError

from apps.accounts.rbac import P, has
from apps.notifications.services import notify

from .models import Activity, Bug, Comment, Issue, Status

S = Bug.State

TASK_STATUS = {
    S.OPEN: Status.TODO, S.ASSIGNED: Status.TODO, S.REOPENED: Status.TODO,
    S.IN_PROGRESS: Status.IN_PROGRESS,
    S.FIXED: Status.IN_REVIEW, S.UNDER_QA: Status.IN_REVIEW,
    S.VERIFIED: Status.DONE,
    S.REJECTED: Status.CANCELLED, S.DUPLICATE: Status.CANCELLED, S.CANNOT_REPRODUCE: Status.CANCELLED,
}
BUG_STATUS_FOR_TASK = {Status.DONE: S.VERIFIED, Status.CANCELLED: S.REJECTED, Status.IN_PROGRESS: S.IN_PROGRESS,
                       Status.IN_REVIEW: S.FIXED}

OPEN_STATES = (S.OPEN, S.ASSIGNED, S.IN_PROGRESS, S.REOPENED, S.FIXED, S.UNDER_QA)
CLOSED_STATES = (S.VERIFIED, S.REJECTED, S.DUPLICATE, S.CANNOT_REPRODUCE)
DISMISS = (S.REJECTED, S.DUPLICATE, S.CANNOT_REPRODUCE)

MOVES = {
    S.OPEN: {S.IN_PROGRESS, *DISMISS},
    S.ASSIGNED: {S.IN_PROGRESS, *DISMISS},
    S.REOPENED: {S.IN_PROGRESS, *DISMISS},
    S.IN_PROGRESS: {S.FIXED, *DISMISS},
    S.FIXED: {S.UNDER_QA, S.VERIFIED, S.REOPENED},
    S.UNDER_QA: {S.VERIFIED, S.REOPENED},
    S.VERIFIED: {S.REOPENED},
    S.REJECTED: {S.REOPENED},
    S.DUPLICATE: {S.REOPENED},
    S.CANNOT_REPRODUCE: {S.REOPENED},
}


class Roles:
    """How the current user relates to a bug."""

    def __init__(self, user, bug: Bug, access):
        issue = bug.issue
        works_here = access.can_work_in(issue.project_id)
        self.developer = works_here and issue.assignee_id == user.pk
        self.qa = works_here and has(user, P.VERIFY_BUGS)
        self.lead = works_here and has(user, P.MANAGE_ISSUES)
        self.reporter = works_here and issue.reporter_id == user.pk
        self.user = user
        self.bug = bug

    def may(self, to) -> tuple[bool, str]:
        """(allowed, reason if not)."""
        bug = self.bug
        if to not in MOVES.get(bug.status, set()):
            return False, f"A bug that is {bug.get_status_display()} can't move to {S(to).label}."
        if to == S.IN_PROGRESS:
            if not bug.issue.assignee_id:
                return False, "Assign a developer first."
            return (self.developer or self.lead), "Only the assigned developer or a manager can start work on this bug."
        if to == S.FIXED:
            return (self.developer or self.lead), "Only the assigned developer or a manager can mark this bug fixed."
        if to == S.UNDER_QA:
            return self.qa, "Only QA can start testing a fix."
        if to == S.VERIFIED:
            if not self.qa:
                return False, "Only QA can verify and close a bug."
            if bug.issue.assignee_id == self.user.pk:
                return False, "You fixed this bug, so someone else in QA has to verify it."
            return True, ""
        if to == S.REOPENED:
            return (self.qa or self.reporter), "Only QA or the person who reported the bug can reopen it."
        if to in DISMISS:
            return (self.developer or self.qa or self.lead), "Only the developer, QA or a manager can close this bug as not a bug."
        return False, "Not allowed."

    def allowed(self) -> list[str]:
        return [to for to in MOVES.get(self.bug.status, ()) if self.may(to)[0]]


def _recipients(issue, *extra):
    people = {issue.assignee, issue.reporter, getattr(issue.bug, "qa_owner", None), *issue.collaborators.all(), *extra}
    return people - {None}


@transaction.atomic
def transition(bug: Bug, to: str, user, access, comment: str = "", fix_details: str = "", duplicate_of=None) -> Bug:
    roles = Roles(user, bug, access)
    ok, why = roles.may(to)
    if not ok:
        if to in MOVES.get(bug.status, set()):
            raise PermissionDenied(why)
        raise ValidationError({"to": why})

    comment = (comment or "").strip()
    if to == S.FIXED:
        fix_details = (fix_details or bug.fix_details).strip()
        if not fix_details:
            raise ValidationError({"fix_details": "Describe the fix so QA knows what to test."})
        bug.fix_details = fix_details
        bug.fixed_at = timezone.now()
    if to in (S.REOPENED, S.REJECTED, S.CANNOT_REPRODUCE) and not comment:
        raise ValidationError({"comment": "Add a short reason. It goes into the discussion."})
    if to == S.DUPLICATE:
        if duplicate_of is None:
            raise ValidationError({"duplicate_of": "Choose the bug this one duplicates."})
        if duplicate_of.pk == bug.pk:
            raise ValidationError({"duplicate_of": "A bug can't duplicate itself."})
        if duplicate_of.issue.project_id != bug.issue.project_id:
            raise ValidationError({"duplicate_of": "Pick a bug from the same project."})
        bug.duplicate_of = duplicate_of
    if to == S.REOPENED:
        bug.reopen_count += 1
        bug.closed_at = None
    if to in CLOSED_STATES:
        bug.closed_at = timezone.now()

    old = bug.status
    bug.status = to
    bug.save()
    issue = bug.issue
    issue.status = TASK_STATUS[to]
    issue.save(update_fields=["status", "resolved_at", "updated_at"])

    detail = f"{S(old).label} → {S(to).label}"
    if to == S.DUPLICATE:
        detail += f" of {bug.duplicate_of.code}"
    Activity.objects.create(issue=issue, actor=user, action="bug status", detail=detail[:255])
    if to == S.FIXED:
        Activity.objects.create(issue=issue, actor=user, action="fix details", detail=bug.fix_details[:255])
    if comment:
        Comment.objects.create(issue=issue, author=user, body=f"[{S(to).label}] {comment}")

    link = f"/issues/{issue.id}"
    title = f"{bug.code} {issue.title}"
    if to == S.FIXED:
        for person in {bug.qa_owner or issue.reporter} - {None}:
            notify(person, "bug_ready_for_qa", f"{bug.code} is fixed and ready for QA", message=issue.title, link=link, actor=user)
    elif to == S.REOPENED:
        notify(issue.assignee, "bug_reopened", f"{bug.code} was reopened", message=comment or issue.title, link=link, actor=user)
    elif to == S.IN_PROGRESS:
        for person in {bug.qa_owner, issue.reporter} - {None}:
            notify(person, "bug_in_progress", f"{bug.code} is being fixed", message=title, link=link, actor=user)
    elif to == S.VERIFIED:
        for person in {issue.assignee, issue.reporter, *issue.collaborators.all()} - {None}:
            notify(person, "bug_verified", f"{bug.code} was verified and closed", message=title, link=link, actor=user)
    else:
        for person in _recipients(issue):
            notify(person, "bug_status_changed", f"{bug.code} is now {S(to).label}", message=title, link=link, actor=user)
    return bug


def sync_assignment(bug: Bug, before_assignee_id, user):
    """Assigning a developer moves Open → Assigned; reassigning restarts at Assigned; unassigning returns to Open."""
    issue = bug.issue
    if issue.assignee_id == before_assignee_id:
        return
    new = None
    if issue.assignee_id and bug.status in (S.OPEN, S.IN_PROGRESS):
        new = S.ASSIGNED
    elif not issue.assignee_id and bug.status in (S.ASSIGNED, S.IN_PROGRESS):
        new = S.OPEN
    if new and new != bug.status:
        old = bug.status
        bug.status = new
        bug.save(update_fields=["status"])
        Issue.objects.filter(pk=issue.pk).update(status=TASK_STATUS[new])
        issue.status = TASK_STATUS[new]
        Activity.objects.create(issue=issue, actor=user, action="bug status", detail=f"{S(old).label} → {S(new).label}")


def ensure_bug(issue: Issue) -> Bug | None:
    """Every issue of type Bug has a Bug row (older bugs and bugs made from the generic form)."""
    if issue.type != Issue.Type.BUG:
        return None
    bug = Bug.objects.filter(issue=issue).first()
    if bug:
        return bug
    status = BUG_STATUS_FOR_TASK.get(issue.status, S.ASSIGNED if issue.assignee_id else S.OPEN)
    bug = Bug(issue=issue, status=status, qa_owner=None, reported_on=timezone.localdate(issue.created_at))
    if status in CLOSED_STATES:
        bug.closed_at = issue.resolved_at
    bug.save()
    if TASK_STATUS[status] != issue.status:
        Issue.objects.filter(pk=issue.pk).update(status=TASK_STATUS[status])
        issue.status = TASK_STATUS[status]
    return bug
