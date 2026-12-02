"""Fill Notification.category, and split two old events into the new, more specific ones."""
from django.db import migrations



def forwards(apps, schema_editor):
    from apps.notifications.models import EVENTS

    Notification = apps.get_model("notifications", "Notification")
    Pref = apps.get_model("notifications", "NotificationPreference")

    for n in Notification.objects.filter(verb__in=["issue_due", "timesheet_decided"]):
        if n.verb == "issue_due":
            n.verb = "issue_overdue" if "overdue" in n.title else "issue_due_soon"
        else:
            n.verb = "timesheet_approved" if "approved" in n.title else "timesheet_returned"
        n.save(update_fields=["verb"])
    for verb, meta in EVENTS.items():
        Notification.objects.filter(verb=verb).update(category=meta["category"])

    # Keep people's old choices for the events that were split.
    for old, new in [("issue_due", ["issue_due_soon", "issue_overdue"]), ("timesheet_decided", ["timesheet_approved", "timesheet_returned"])]:
        for p in Pref.objects.filter(event=old):
            for event in new:
                Pref.objects.update_or_create(user_id=p.user_id, event=event, defaults={"in_app": p.in_app, "email": p.email})
            p.delete()


class Migration(migrations.Migration):
    dependencies = [("notifications", "0002_push_settings_categories")]
    operations = [migrations.RunPython(forwards, migrations.RunPython.noop)]
