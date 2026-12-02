from django.db.models import Q

from apps.leave.models import Holiday, LeaveRequest
from apps.projects.models import Issue
from apps.projects.permissions import Access, visible_projects


def calendar_events(user, start, end, kinds=("issue", "leave", "holiday"), mine=False, project=None):
    """All-day events between start and end (inclusive) that `user` may see."""
    events = []
    if "issue" in kinds:
        issues = Issue.objects.filter(
            project__in=visible_projects(user).filter(is_archived=False), due_date__range=(start, end)
        ).select_related("project", "assignee__employee").prefetch_related("collaborators")
        if mine:
            issues = issues.filter(assignee=user)
        if project:
            issues = issues.filter(project_id=project)
        access = Access(user)
        for i in issues:
            events.append({
                "id": f"issue-{i.id}", "kind": "issue", "start": i.due_date.isoformat(), "end": i.due_date.isoformat(),
                "title": i.title, "key": i.key, "issue_id": i.id, "status": i.status, "type": i.type,
                "priority": i.priority, "color": i.project.color, "project": i.project.name,
                "assignee": i.assignee.full_name if i.assignee else None, "mine": i.assignee_id == user.pk,
                "link": f"/issues/{i.id}", "editable": access.can_edit_issue(i),
            })
    if "leave" in kinds:
        # Approved leave is public (who's off); your own pending leave shows as tentative.
        leaves = LeaveRequest.objects.filter(start_date__lte=end, end_date__gte=start).filter(
            Q(status="approved") | Q(status="pending", user=user)
        ).select_related("user__employee", "leave_type")
        if mine:
            leaves = leaves.filter(user=user)
        for r in leaves:
            events.append({
                "id": f"leave-{r.id}", "kind": "leave", "start": r.start_date.isoformat(), "end": r.end_date.isoformat(),
                "title": f"{r.user.full_name} · {r.leave_type.name}", "person": r.user.full_name, "user_id": r.user_id,
                "leave_type": r.leave_type.name, "half_day": r.half_day, "color": r.leave_type.color,
                "tentative": r.status == "pending", "mine": r.user_id == user.pk, "link": "/leave",
            })
    if "holiday" in kinds:
        for h in Holiday.objects.filter(date__range=(start, end)):
            events.append({
                "id": f"holiday-{h.id}", "kind": "holiday", "start": h.date.isoformat(), "end": h.date.isoformat(),
                "title": h.name, "color": "#f59e0b", "link": None,
            })
    return sorted(events, key=lambda e: (e["start"], {"holiday": 0, "leave": 1, "issue": 2}[e["kind"]]))
