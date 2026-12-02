from django.db import migrations

DEFAULTS = [
    # name, code, color, quota, paid, order
    ("Casual leave", "CL", "#6366f1", 12, True, 1),
    ("Sick leave", "SL", "#f43f5e", 10, True, 2),
    ("Earned leave", "EL", "#10b981", 15, True, 3),
    ("Unpaid leave", "UL", "#94a3b8", 0, False, 4),
]


def create(apps, schema_editor):
    LeaveType = apps.get_model("leave", "LeaveType")
    for name, code, color, quota, paid, order in DEFAULTS:
        LeaveType.objects.get_or_create(code=code, defaults=dict(name=name, color=color, annual_quota=quota, is_paid=paid, order=order))


class Migration(migrations.Migration):
    dependencies = [("leave", "0001_initial")]
    operations = [migrations.RunPython(create, migrations.RunPython.noop)]
