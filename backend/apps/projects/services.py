"""History and notifications for issue changes, shared by the task and bug endpoints."""
from apps.notifications.services import notify

from .models import CLOSED, Activity, Bug, Issue, Status

TRACKED = {
    "status": "status", "assignee_id": "assignee", "priority": "priority", "title": "title", "due_date": "due date",
    "start_date": "start date", "module_id": "module", "estimate_hours": "estimate", "type": "type", "parent_id": "parent",
    "story_points": "story points", "labels": "labels",
}
BUG_TRACKED = {
    "severity": "severity", "environment": "environment", "platform": "platform", "qa_owner_id": "QA engineer",
    "steps_to_reproduce": "steps to reproduce", "expected_result": "expected result", "actual_result": "actual result",
    "browser": "browser", "browser_version": "browser version", "device": "device", "os": "OS",
}


def link(issue):
    return f"/issues/{issue.id}"


def label(issue):
    bug = getattr(issue, "bug", None) if issue.type == Issue.Type.BUG else None
    return bug.code if bug else issue.key


def people_on(issue, *, assignee=True, reporter=True):
    """Everyone following an issue: assignee, reporter, collaborators and, for bugs, the QA engineer."""
    people = set(issue.collaborators.all())
    if assignee and issue.assignee:
        people.add(issue.assignee)
    if reporter and issue.reporter:
        people.add(issue.reporter)
    bug = getattr(issue, "bug", None) if issue.type == Issue.Type.BUG else None
    if bug and bug.qa_owner:
        people.add(bug.qa_owner)
    return people


def _display(obj, field):
    value = getattr(obj, field)
    if field == "status":
        return obj.get_status_display()
    if field == "priority":
        return obj.get_priority_display()
    if field == "type":
        return obj.get_type_display()
    if field in ("severity", "environment", "platform"):
        return getattr(obj, f"get_{field}_display")()
    if field == "assignee_id":
        return obj.assignee.full_name if obj.assignee else "Unassigned"
    if field == "qa_owner_id":
        return obj.qa_owner.full_name if obj.qa_owner else "None"
    if field == "module_id":
        return obj.module.name if obj.module else "None"
    if field == "parent_id":
        return obj.parent.key if obj.parent else "None"
    if field in ("steps_to_reproduce", "expected_result", "actual_result"):
        return "updated"
    return str(value) if value not in (None, "") else "—"


def snapshot(issue):
    return {
        "issue": Issue.objects.select_related("assignee", "module", "parent__project").get(pk=issue.pk),
        "collaborators": set(issue.collaborators.all()),
        "blocked_by": set(issue.blocked_by.all()),
        "related": set(issue.related.all()),
        "description": issue.description,
    }


def record_new(issue, user):
    Activity.objects.create(issue=issue, actor=user, action="created", detail=issue.get_type_display())
    if issue.parent_id:
        Activity.objects.create(issue=issue.parent, actor=user, action="subtask", detail=f"added {issue.key} {issue.title}"[:255])
    tag = label(issue)
    if issue.assignee:
        notify(issue.assignee, verb_for(issue, "assigned"), f"{tag} was assigned to you", message=issue.title, link=link(issue), actor=user)
    for person in issue.collaborators.all():
        notify(person, "issue_collaborator", f"You were added to {tag}", message=issue.title, link=link(issue), actor=user)


def record_changes(before: dict, issue: Issue, user, bug_before: Bug | None = None):
    old = before["issue"]
    tag = label(issue)
    changed = []
    for field, name in TRACKED.items():
        if getattr(old, field) == getattr(issue, field):
            continue
        changed.append(field)
        if field in ("status", "priority"):
            detail = f"{_display(old, field)} → {_display(issue, field)}"
        else:
            detail = _display(issue, field)
        Activity.objects.create(issue=issue, actor=user, action=name, detail=detail[:255])
    if before["description"] != issue.description:
        Activity.objects.create(issue=issue, actor=user, action="description", detail="updated")

    if bug_before is not None:
        bug = issue.bug
        for field, name in BUG_TRACKED.items():
            if getattr(bug_before, field) != getattr(bug, field):
                Activity.objects.create(issue=issue, actor=user, action=name, detail=_display(bug, field)[:255])

    collabs = set(issue.collaborators.all())
    added, removed = collabs - before["collaborators"], before["collaborators"] - collabs
    for person in added:
        Activity.objects.create(issue=issue, actor=user, action="collaborator", detail=f"added {person.full_name}")
        notify(person, "issue_collaborator", f"You were added to {tag}", message=issue.title, link=link(issue), actor=user)
    for person in removed:
        Activity.objects.create(issue=issue, actor=user, action="collaborator", detail=f"removed {person.full_name}")

    for kind, verb in (("blocked_by", "waits on"), ("related", "relates to")):
        now = set(getattr(issue, kind).all())
        for other in now - before[kind]:
            Activity.objects.create(issue=issue, actor=user, action="link", detail=f"{verb} {other.key}")
        for other in before[kind] - now:
            Activity.objects.create(issue=issue, actor=user, action="link", detail=f"no longer {verb} {other.key}")

    # Notifications
    if "assignee_id" in changed:
        if issue.assignee:
            notify(issue.assignee, verb_for(issue, "assigned"), f"{tag} was assigned to you", message=issue.title, link=link(issue), actor=user)
        to = issue.assignee.full_name if issue.assignee else "nobody"
        # The previous assignee, and for bugs the QA engineer testing it, hear who has it now.
        qa = getattr(getattr(issue, "bug", None), "qa_owner", None) if issue.type == Issue.Type.BUG else None
        for person in {old.assignee, qa} - {None, issue.assignee}:
            notify(person, verb_for(issue, "reassigned"), f"{tag} was reassigned to {to}", message=issue.title, link=link(issue), actor=user)
    if "status" in changed and issue.type != Issue.Type.BUG:
        done = issue.status == Status.DONE
        for person in people_on(issue):
            if done:
                notify(person, "issue_completed", f"{tag} was completed", message=issue.title, link=link(issue), actor=user)
            else:
                notify(person, "issue_status_changed", f"{tag} moved to {issue.get_status_display()}",
                       message=issue.title, link=link(issue), actor=user)
    if "status" in changed and issue.status in CLOSED:
        unblocked(issue, user)
    worth = [f for f in ("priority", "due_date", "start_date", "title", "estimate_hours", "module_id") if f in changed]
    if worth:
        names = ", ".join(TRACKED[f] for f in worth)
        for person in people_on(issue, reporter=False) - {issue.assignee if "assignee_id" in changed else None}:
            notify(person, "issue_updated", f"{tag}: {names} changed", message=issue.title, link=link(issue), actor=user)
    return changed


def verb_for(issue, event):
    """The notification verb for an issue event: bug_* for bugs, issue_* for everything else."""
    return f"bug_{event}" if issue.type == Issue.Type.BUG else f"issue_{event}"


def unblocked(issue, user):
    """Tell people whose work was waiting on `issue` once nothing else blocks them."""
    for waiting in issue.blocks.exclude(status__in=CLOSED).select_related("assignee", "project"):
        if not waiting.blocked_by.exclude(status__in=CLOSED).exists():
            notify(waiting.assignee, "issue_unblocked", f"{waiting.key} is no longer blocked",
                   message=f"{issue.key} {issue.title} is {issue.get_status_display().lower()}.", link=link(waiting), actor=user)


def due_reminders(today):
    """Daily: remind assignees about work due tomorrow, and once on the first day it is overdue."""
    from datetime import timedelta

    sent = 0
    open_issues = Issue.objects.exclude(status__in=CLOSED).filter(assignee__isnull=False).select_related("project", "assignee")
    for issue in open_issues.filter(due_date=today + timedelta(days=1)):
        sent += bool(notify(issue.assignee, "issue_due_soon", f"{label(issue)} is due tomorrow", message=issue.title, link=link(issue)))
    for issue in open_issues.filter(due_date=today - timedelta(days=1)):
        sent += bool(notify(issue.assignee, "issue_overdue", f"{label(issue)} is overdue", message=issue.title, link=link(issue)))
        if issue.reporter and issue.reporter != issue.assignee:
            notify(issue.reporter, "issue_overdue", f"{label(issue)} is overdue", message=f"{issue.title} · {issue.assignee.full_name}", link=link(issue))
    return sent


__all__ = ["verb_for", "record_new", "record_changes", "snapshot", "people_on", "unblocked", "due_reminders", "Status"]
