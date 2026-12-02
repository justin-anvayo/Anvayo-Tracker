"""Give every existing issue of type Bug its QA record, with a lifecycle state matching its task status."""
from django.db import migrations
from django.utils import timezone

TASK_TO_BUG = {"done": "verified", "cancelled": "rejected", "in_progress": "in_progress", "in_review": "fixed"}
BUG_TO_TASK = {"open": "todo", "assigned": "todo", "in_progress": "in_progress", "fixed": "in_review",
               "verified": "done", "rejected": "cancelled"}


def forwards(apps, schema_editor):
    Issue = apps.get_model("projects", "Issue")
    Bug = apps.get_model("projects", "Bug")
    number = Bug.objects.order_by("-number").values_list("number", flat=True).first() or 0
    for issue in Issue.objects.filter(type="bug", bug__isnull=True).order_by("created_at", "id"):
        number += 1
        state = TASK_TO_BUG.get(issue.status) or ("assigned" if issue.assignee_id else "open")
        Bug.objects.create(
            issue=issue, number=number, status=state, reported_on=timezone.localdate(issue.created_at),
            closed_at=issue.resolved_at if state in ("verified", "rejected") else None,
            fixed_at=issue.resolved_at if state == "verified" else None,
        )
        if BUG_TO_TASK[state] != issue.status:
            Issue.objects.filter(pk=issue.pk).update(status=BUG_TO_TASK[state])


class Migration(migrations.Migration):
    dependencies = [("projects", "0002_tasks_and_bugs")]
    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
