"""The company overview for Super Admins and HR: people, projects, tasks, QA, leave and timesheets in one call."""
from datetime import timedelta

from django.db.models import Count, Q, Sum
from django.utils import timezone
from rest_framework.exceptions import PermissionDenied, ValidationError
from rest_framework.response import Response
from rest_framework.views import APIView

from apps.accounts.models import User
from apps.accounts.rbac import P, ROLE_PERMISSIONS, has
from apps.employees.models import Department, Employee
from apps.leave.models import LeaveRequest
from apps.projects.bugs import DISMISS, OPEN_STATES
from apps.projects.models import CLOSED, Bug, Issue, Project, Status
from apps.projects.serializers import UserMiniSerializer
from apps.timesheets.models import TimeEntry, Timesheet, week_start

from .tables import NOT_TASKS, _days_in, project_stats, schedule

PERIODS = {"7": 7, "30": 30, "90": 90, "365": 365}


class CompanyOverview(APIView):
    def get(self, request):
        if not has(request.user, P.VIEW_COMPANY_OVERVIEW):
            raise PermissionDenied("The company overview is for Super Admins and HR.")
        period = request.query_params.get("days", "30")
        if period not in PERIODS:
            raise ValidationError({"days": "Use 7, 30, 90 or 365."})
        today = timezone.localdate()
        since = today - timedelta(days=PERIODS[period] - 1)
        return Response({
            "period": {"days": PERIODS[period], "from": since, "to": today},
            "employees": self.employees(today, since),
            "projects": self.projects(today),
            "tasks": self.tasks(today, since),
            "qa": self.qa(since),
            "leave_time": self.leave_time(today, since),
            "trend": self.trend(today),
        })

    # ------------------------------------------------------------ sections

    def employees(self, today, since):
        current = Employee.objects.exclude(status=Employee.Status.RESIGNED)
        away = (LeaveRequest.objects.filter(status="approved", start_date__lte=today, end_date__gte=today)
                .values("user").distinct().count())
        return {
            "total": current.count(),
            "active": current.filter(status=Employee.Status.ACTIVE).count(),
            "on_leave_today": away,
            "long_leave": current.filter(status=Employee.Status.ON_LEAVE).count(),
            "notice": current.filter(status=Employee.Status.NOTICE).count(),
            "joined": Employee.objects.filter(join_date__range=(since, today)).count(),
            "resigned": Employee.objects.filter(resignation_date__range=(since, today)).count(),
            "left": Employee.objects.filter(exit_date__range=(since, today)).count(),
            "by_department": [
                {"id": d.pk, "name": d.name, "count": d.n}
                for d in Department.objects.annotate(n=Count("employees", filter=~Q(employees__status=Employee.Status.RESIGNED))).order_by("-n", "name")
            ],
        }

    def projects(self, today):
        qs = Project.objects.filter(is_archived=False).select_related("lead")
        stats = project_stats(qs)
        rows, by_status = [], {k: 0 for k, _ in Project.State.choices}
        done = total = 0
        for p in qs:
            st = stats.get(p.pk, {})
            by_status[p.status] += 1
            sched, elapsed = schedule(p, st.get("progress", 0), today)
            if p.status not in (Project.State.COMPLETED, Project.State.CANCELLED):
                done += st.get("top_done", 0)
                total += st.get("top", 0) - st.get("top_cancelled", 0)
            if sched in ("Delayed", "At risk"):
                rows.append({
                    "id": p.pk, "key": p.key, "name": p.name, "color": p.color, "schedule": sched, "progress": st.get("progress", 0),
                    "elapsed": elapsed, "target_date": p.target_date, "days_late": (today - p.target_date).days if sched == "Delayed" else None,
                    "lead": p.lead.full_name if p.lead else None, "overdue": st.get("overdue", 0),
                })
        rows.sort(key=lambda r: (r["schedule"] != "Delayed", -(r["days_late"] or 0), r["progress"]))
        return {
            "active": by_status["active"], "planning": by_status["planning"], "on_hold": by_status["on_hold"],
            "completed": by_status["completed"], "cancelled": by_status["cancelled"],
            "delayed": sum(r["schedule"] == "Delayed" for r in rows), "at_risk": sum(r["schedule"] == "At risk" for r in rows),
            "progress": round(done * 100 / total) if total else 0,
            "attention": rows[:6],
        }

    def tasks(self, today, since):
        qs = Issue.objects.filter(project__is_archived=False).exclude(type__in=NOT_TASKS)
        open_q = ~Q(status__in=CLOSED)
        c = qs.aggregate(
            total=Count("id"),
            pending=Count("id", filter=Q(status__in=[Status.BACKLOG, Status.TODO])),
            in_progress=Count("id", filter=Q(status=Status.IN_PROGRESS)),
            in_review=Count("id", filter=Q(status=Status.IN_REVIEW)),
            blocked=Count("id", filter=Q(status=Status.BLOCKED)),
            completed=Count("id", filter=Q(status=Status.DONE)),
            cancelled=Count("id", filter=Q(status=Status.CANCELLED)),
            overdue=Count("id", filter=open_q & Q(due_date__lt=today)),
            completed_period=Count("id", filter=Q(status=Status.DONE, resolved_at__date__range=(since, today))),
            created_period=Count("id", filter=Q(created_at__date__range=(since, today))),
        )
        return c

    def qa(self, since):
        qs = Bug.objects.filter(issue__project__is_archived=False)
        return qs.aggregate(
            total=Count("pk"),
            open=Count("pk", filter=Q(status__in=OPEN_STATES)),
            critical=Count("pk", filter=Q(status__in=OPEN_STATES, severity="critical")),
            unassigned=Count("pk", filter=Q(status=Bug.State.OPEN)),
            with_developers=Count("pk", filter=Q(status__in=[Bug.State.ASSIGNED, Bug.State.IN_PROGRESS, Bug.State.REOPENED])),
            waiting_qa=Count("pk", filter=Q(status__in=[Bug.State.FIXED, Bug.State.UNDER_QA])),
            reopened=Count("pk", filter=Q(status=Bug.State.REOPENED)),
            closed=Count("pk", filter=Q(status=Bug.State.VERIFIED)),
            dismissed=Count("pk", filter=Q(status__in=DISMISS)),
            reported_period=Count("pk", filter=Q(reported_on__gte=since)),
            closed_period=Count("pk", filter=Q(status=Bug.State.VERIFIED, closed_at__date__gte=since)),
        )

    def leave_time(self, today, since):
        pending = LeaveRequest.objects.filter(status="pending")
        oldest = pending.order_by("created_at").values_list("created_at", flat=True).first()
        approved = list(LeaveRequest.objects.filter(status="approved", start_date__lte=today, end_date__gte=since).select_related("leave_type"))
        away = (LeaveRequest.objects.filter(status="approved", start_date__lte=today, end_date__gte=today)
                .select_related("user__employee", "leave_type").order_by("end_date"))
        last_week = week_start(today) - timedelta(days=7)
        loggers = User.objects.filter(is_active=True, role__in=[r for r, p in ROLE_PERMISSIONS.items() if P.LOG_TIME in p])
        loggers = loggers.filter(Q(employee__isnull=True) | Q(employee__join_date__lte=last_week + timedelta(days=6)))
        sheets = dict(Timesheet.objects.filter(week_start=last_week).values_list("status").annotate(n=Count("id")).order_by())
        handed_in = sheets.get("submitted", 0) + sheets.get("approved", 0)
        return {
            "leave_pending": pending.count(),
            "leave_oldest_days": (timezone.now() - oldest).days if oldest else None,
            "leave_approved": len(approved),
            "leave_approved_days": round(sum(_days_in(r, since, today) for r in approved), 1),
            "away_today": [
                {"user": UserMiniSerializer(r.user).data, "type": r.leave_type.name, "color": r.leave_type.color,
                 "until": r.end_date, "half_day": r.half_day}
                for r in away[:12]
            ],
            "away_count": away.values("user").distinct().count(),
            "timesheets_pending": Timesheet.objects.filter(status="submitted").count(),
            "timesheets_approved_period": Timesheet.objects.filter(status="approved", reviewed_at__date__gte=since).count(),
            "last_week": {
                "week_start": last_week, "expected": loggers.count(), "approved": sheets.get("approved", 0),
                "submitted": sheets.get("submitted", 0), "returned": sheets.get("rejected", 0),
                "not_submitted": max(loggers.count() - handed_in, 0),
            },
            "hours_period": TimeEntry.objects.filter(date__range=(since, today)).aggregate(m=Sum("minutes"))["m"] or 0,
        }

    def trend(self, today):
        """Last 12 weeks: tasks completed, bugs reported and bugs closed."""
        start = week_start(today) - timedelta(weeks=11)
        weeks = {start + timedelta(weeks=i): {"week": start + timedelta(weeks=i), "tasks_done": 0, "bugs_reported": 0, "bugs_closed": 0} for i in range(12)}
        for d in (Issue.objects.filter(status=Status.DONE, resolved_at__date__gte=start, project__is_archived=False).exclude(type__in=NOT_TASKS)
                  .values_list("resolved_at", flat=True)):
            weeks[week_start(timezone.localdate(d))]["tasks_done"] += 1
        for d in Bug.objects.filter(reported_on__gte=start).values_list("reported_on", flat=True):
            if d <= today:
                weeks[week_start(d)]["bugs_reported"] += 1
        for d in Bug.objects.filter(status=Bug.State.VERIFIED, closed_at__date__gte=start).values_list("closed_at", flat=True):
            weeks[week_start(timezone.localdate(d))]["bugs_closed"] += 1
        return list(weeks.values())

