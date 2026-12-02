"""Create demo data for local development. Never run this in production."""
import random
from datetime import date, timedelta

from django.conf import settings
from django.core.management.base import BaseCommand, CommandError
from django.utils import timezone

from apps.accounts.models import Role, User
from apps.employees.models import Department, Employee
from apps.leave.models import Holiday, LeaveRequest, LeaveType, working_days
from apps.projects.models import Activity, Comment, Issue, Project
from apps.timesheets.models import TimeEntry, Timesheet, week_start

PASSWORD = "Demo@12345"

PEOPLE = [
    # code, first, last, email, role, dept, designation, manager code
    ("EMP001", "Admin", "User", "admin@example.com", Role.SUPER_ADMIN, "Management", "Administrator", None),
    ("EMP002", "Priya", "Shah", "hr@example.com", Role.HR, "Human Resources", "HR Manager", "EMP001"),
    ("EMP003", "Rahul", "Mehta", "manager@example.com", Role.MANAGER, "Engineering", "Engineering Manager", "EMP001"),
    ("EMP004", "Anita", "Desai", "dev@example.com", Role.DEVELOPER, "Engineering", "Software Engineer", "EMP003"),
    ("EMP005", "Vikram", "Rao", "vikram@example.com", Role.DEVELOPER, "Engineering", "Frontend Engineer", "EMP003"),
    ("EMP006", "Sara", "Khan", "sara@example.com", Role.QA, "Quality", "QA Engineer", "EMP003"),
    ("EMP007", "Kabir", "Iyer", "kabir@example.com", Role.PROJECT_ADMIN, "Product", "Product Manager", "EMP001"),
]

PROJECTS = [
    ("WEB", "Customer Portal", "#6366f1", "manager@example.com", "Self-service portal for customers."),
    ("MOB", "Mobile App", "#ec4899", "kabir@example.com", "iOS and Android app."),
    ("OPS", "Internal Ops", "#14b8a6", "manager@example.com", "Infrastructure, CI and tooling."),
]

NOT_MEMBERS = {("MOB", "dev@example.com"), ("OPS", "vikram@example.com")}

TITLES = [
    ("Login page shows wrong error on expired token", "bug"), ("Add dark mode toggle", "story"),
    ("Set up CI pipeline for staging", "task"), ("Crash when uploading large photo", "bug"),
    ("Export issues to CSV", "story"), ("Payment checkout flow", "epic"), ("Improve dashboard load time", "task"),
    ("Push notifications for mentions", "story"), ("Fix timezone in due dates", "bug"),
    ("Write API docs for v2", "task"), ("Onboarding tutorial screens", "story"), ("Database backup automation", "task"),
    ("Search returns duplicates", "bug"), ("Role-based menu visibility", "story"), ("Upgrade Django to 5.2", "task"),
    ("Profile photo cropping", "story"), ("Session expires too early", "bug"), ("Sprint planning view", "epic"),
    ("Accessibility audit fixes", "task"), ("Slow query on employee list", "bug"), ("Email digest of activity", "story"),
    ("Monitoring alerts to Slack", "task"), ("Offline mode for mobile", "epic"), ("Fix broken link in invite email", "bug"),
]


class Command(BaseCommand):
    help = "Create demo departments, employees, projects and issues (password: Demo@12345)"

    def handle(self, *args, **options):
        if not settings.DEBUG:
            raise CommandError("seed_demo only runs with DEBUG=1.")
        employees = {}
        for code, first, last, email, role, dept_name, designation, mgr in PEOPLE:
            dept, _ = Department.objects.get_or_create(name=dept_name)
            user = User.objects.filter(email=email).first()
            if not user:
                # Admin flags follow the role (User.save).
                user = User.objects.create_user(email=email, password=PASSWORD, first_name=first, last_name=last, role=role)
            emp, _ = Employee.objects.get_or_create(
                user=user,
                defaults=dict(
                    emp_code=code, department=dept, designation=designation,
                    manager=employees.get(mgr), join_date=date(2026, 1, 5),
                ),
            )
            employees[code] = emp

        if not Project.objects.exists():
            self._seed_projects()
        if not Holiday.objects.exists():
            self._seed_holidays()
        if not TimeEntry.objects.exists():
            self._seed_time()
        if not LeaveRequest.objects.exists():
            self._seed_leave()

        self.stdout.write(self.style.SUCCESS(f"Demo data ready. Log in with any of these, password {PASSWORD}:"))
        for p in PEOPLE:
            self.stdout.write(f"  {p[3]:<22} {p[4].label}")

    def _seed_projects(self):
        rng = random.Random(7)
        users = list(User.objects.filter(is_active=True))
        workers = [u for u in users if u.role in (Role.DEVELOPER, Role.QA, Role.MANAGER, Role.PROJECT_ADMIN)]
        today = timezone.localdate()
        titles = iter(TITLES * 2)
        for key, name, color, lead_email, desc in PROJECTS:
            lead = User.objects.get(email=lead_email)
            project = Project.objects.create(key=key, name=name, color=color, lead=lead, description=desc, created_by=lead)
            # Not everyone is on every project, so developers see different boards.
            members = [u for u in workers if (key, u.email) not in NOT_MEMBERS]
            project.members.set(members)
            for _ in range(rng.randint(9, 13)):
                title, kind = next(titles)
                status = rng.choices(["todo", "in_progress", "in_review", "done"], [3, 3, 2, 4])[0]
                issue = Issue.objects.create(
                    project=project, title=title, type=kind, status=status,
                    priority=rng.choice([1, 2, 3, 3, 4, 4, 5]),
                    assignee=rng.choice(members + [None]), reporter=lead,
                    due_date=today + timedelta(days=rng.randint(-5, 20)) if rng.random() < 0.7 else None,
                    story_points=rng.choice([1, 2, 3, 5, 8, None]),
                    description="Steps, context and acceptance criteria go here.",
                )
                # Spread creation / resolution across the last two weeks so the trend chart has shape.
                created = timezone.now() - timedelta(days=rng.randint(1, 13), hours=rng.randint(0, 8))
                resolved = created + timedelta(days=rng.randint(0, 3)) if status == "done" else None
                if resolved and resolved > timezone.now():
                    resolved = timezone.now()
                Issue.objects.filter(pk=issue.pk).update(created_at=created, resolved_at=resolved)
                Activity.objects.create(issue=issue, actor=lead, action="created", detail=issue.get_type_display())
                if rng.random() < 0.4 and issue.assignee:
                    Comment.objects.create(issue=issue, author=issue.assignee, body="Looking into this today.")
                    Activity.objects.create(issue=issue, actor=issue.assignee, action="commented", detail="Looking into this today.")

    def _seed_holidays(self):
        # Fixed-date public holidays; HR can add the rest from the Leave page.
        for year in (timezone.localdate().year, timezone.localdate().year + 1):
            for m, d, name in [(1, 1, "New Year's Day"), (1, 26, "Republic Day"), (8, 15, "Independence Day"),
                               (10, 2, "Gandhi Jayanti"), (12, 25, "Christmas")]:
                Holiday.objects.get_or_create(date=date(year, m, d), defaults={"name": name})

    def _seed_time(self):
        """Two past weeks (approved / submitted) and the current week in progress for demo people."""
        rng = random.Random(11)
        today = timezone.localdate()
        this_week = week_start(today)
        people = User.objects.filter(email__in=["dev@example.com", "vikram@example.com", "sara@example.com", "manager@example.com"])
        for user in people:
            issues = list(Issue.objects.filter(project__members=user)[:8])
            if not issues:
                continue
            for offset, status in ((14, "approved"), (7, "submitted"), (0, None)):
                start = this_week - timedelta(days=offset)
                for i in range(5):
                    day = start + timedelta(days=i)
                    if day > today:
                        break
                    left = rng.choice([360, 420, 480, 480])
                    while left > 0:
                        m = min(left, rng.choice([60, 90, 120, 180]))
                        issue = rng.choice(issues)
                        TimeEntry.objects.create(user=user, issue=issue, date=day, minutes=m,
                                                 description=rng.choice(["Implementation", "Code review", "Testing", "Bug fixing", "Pairing"]),
                                                 billable=rng.random() < 0.8)
                        left -= m
                if status:
                    mgr = user.employee.manager.user if user.employee.manager else None
                    Timesheet.objects.create(user=user, week_start=start, status=status, submitted_at=timezone.now(),
                                             reviewer=mgr if status == "approved" else None,
                                             reviewed_at=timezone.now() if status == "approved" else None)

    def _seed_leave(self):
        today = timezone.localdate()
        cl, sl, el = (LeaveType.objects.get(code=c) for c in ("CL", "SL", "EL"))
        mgr = User.objects.get(email="manager@example.com")
        hr = User.objects.get(email="hr@example.com")

        def add(email, lt, start_off, length, status, reason, approver=None):
            start = today + timedelta(days=start_off)
            end = start + timedelta(days=length - 1)
            days = working_days(start, end)
            if not days or start.year != end.year:
                return
            LeaveRequest.objects.create(user=User.objects.get(email=email), leave_type=lt, start_date=start, end_date=end,
                                        days=days, reason=reason, status=status, approver=approver,
                                        decided_at=timezone.now() if approver else None)

        add("dev@example.com", sl, -20, 2, "approved", "Fever", mgr)
        add("vikram@example.com", cl, -40, 1, "approved", "Personal work", mgr)
        add("sara@example.com", el, -60, 5, "approved", "Vacation", mgr)
        add("kabir@example.com", cl, -10, 1, "approved", "Bank work", hr)
        add("vikram@example.com", el, 9, 3, "approved", "Family function", mgr)
        add("dev@example.com", cl, 16, 2, "pending", "Wedding in the family")
        add("sara@example.com", cl, 5, 1, "pending", "Personal")
