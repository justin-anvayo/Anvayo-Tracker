"""
The ten reports. Each one is a definition (filters, options) plus a builder that returns summary
numbers, a chart and a table. The JSON view and the CSV export both call the same builder, so an
export holds exactly the rows the person is allowed to see, never more.

Scoping rules (on top of the role list in rbac.REPORTS):
- People reports: HR and Super Admins see everyone; managers see their direct reports.
- Project, task and bug reports: only projects the viewer can see; archived projects are left out.
- Workload: admins and project admins see everyone; managers see their team and project members.
- QA performance: a QA engineer sees only their own row.
- Time and leave: people who see all time / all leave get everyone; others get themselves and
  their direct reports.
Filters only ever narrow that scope.
"""
import csv
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date as Date, timedelta
from typing import Callable

from django.db.models import Count, Q, Sum
from django.utils import timezone
from rest_framework.exceptions import ValidationError

from apps.accounts.models import Role, User
from apps.accounts.rbac import P, ROLE_PERMISSIONS, has, is_admin
from apps.employees.access import report_user_ids, sees_all_leave, sees_all_time
from apps.employees.models import Department, Employee
from apps.leave.models import LeaveRequest, LeaveType, working_days
from apps.projects.bugs import DISMISS, OPEN_STATES
from apps.projects.models import CLOSED, Activity, Bug, Issue, Project, Status
from apps.projects.permissions import visible_projects
from apps.timesheets.models import TimeEntry, Timesheet, week_start

MAX_ROWS = 2000  # on screen; the CSV has everything
MAX_RANGE_DAYS = 731
DAY_MINUTES = 8 * 60
NOT_TASKS = (Issue.Type.BUG, Issue.Type.EPIC)  # "tasks" = tasks and stories; bugs have their own reports
S = Bug.State


# ---------------------------------------------------------------- definitions


@dataclass
class Filters:
    start: Date | None = None
    end: Date | None = None
    project: int | None = None
    user: int | None = None
    department: int | None = None
    options: dict = field(default_factory=dict)


@dataclass
class Report:
    key: str
    label: str
    group: str
    description: str
    filters: tuple[str, ...]
    build: Callable
    default_range: str = "30"  # "30" = last 30 days, "year" = 1 Jan to today, "whole_year" = 1 Jan to 31 Dec, "" = no dates
    date_meaning: str = ""
    options: tuple[dict, ...] = ()

    def meta(self):
        return {
            "key": self.key, "label": self.label, "group": self.group, "description": self.description,
            "filters": list(self.filters), "default_range": self.default_range, "date_meaning": self.date_meaning,
            "options": [{**o, "choices": [{"value": v, "label": lbl} for v, lbl in o["choices"]]} for o in self.options],
        }


REGISTRY: dict[str, Report] = {}


def register(**kw):
    def wrap(fn):
        REGISTRY[kw["key"]] = Report(build=fn, **kw)
        return fn
    return wrap


def option(key, label, choices, default=None):
    return {"key": key, "label": label, "choices": tuple(choices), "default": default or choices[0][0]}


def C(key, label, kind="text"):
    """A column. kind: text, number, minutes, percent, date, bool, days."""
    return {"key": key, "label": label, "kind": kind}


def tile(label, value, kind="number", hint=""):
    return {"label": label, "value": value, "kind": kind, "hint": hint}


def chart(data, x, series, stacked=False, unit=""):
    return {"data": data, "x": x, "series": [{"key": k, "label": lbl} for k, lbl in series], "stacked": stacked, "unit": unit}


# ---------------------------------------------------------------- request parsing


def _int(q, name):
    v = q.get(name)
    if v in (None, ""):
        return None
    try:
        return int(v)
    except ValueError:
        raise ValidationError({name: "Must be a number."})


def parse_filters(request, rep: Report) -> Filters:
    q = request.query_params
    f = Filters()
    if "date" in rep.filters:
        today = timezone.localdate()
        default = today.replace(month=1, day=1) if rep.default_range in ("year", "whole_year") else today - timedelta(days=29)
        default_end = today.replace(month=12, day=31) if rep.default_range == "whole_year" else today
        try:
            f.start = Date.fromisoformat(q["from"]) if q.get("from") else default
            f.end = Date.fromisoformat(q["to"]) if q.get("to") else default_end
        except ValueError:
            raise ValidationError({"detail": "Dates must be YYYY-MM-DD."})
        if f.end < f.start:
            raise ValidationError({"detail": "'to' must be on or after 'from'."})
        if (f.end - f.start).days > MAX_RANGE_DAYS:
            raise ValidationError({"detail": "Pick a range of two years or less."})
    for name in ("project", "user", "department"):
        if name in rep.filters:
            setattr(f, name, _int(q, name))
    for o in rep.options:
        v = q.get(o["key"]) or o["default"]
        if v not in {c[0] for c in o["choices"]}:
            raise ValidationError({o["key"]: f"Must be one of: {', '.join(c[0] for c in o['choices'])}."})
        f.options[o["key"]] = v
    return f


# ---------------------------------------------------------------- shared helpers


def _dept(user) -> str:
    emp = getattr(user, "employee", None)
    return emp.department.name if emp and emp.department_id else ""


def _name(user) -> str:
    return user.full_name if user else ""


def _day(dt):
    return timezone.localdate(dt) if dt else None


def _pct(part, whole, digits=0):
    return round(part * 100 / whole, digits) if whole else None


def _avg(values, digits=1):
    values = [v for v in values if v is not None]
    return round(sum(values) / len(values), digits) if values else None


def _weeks(start, end):
    w, out = week_start(start), []
    while w <= end:
        out.append(w)
        w += timedelta(days=7)
    return out


def _months(start, end):
    m, out = start.replace(day=1), []
    while m <= end:
        out.append(m)
        m = (m + timedelta(days=32)).replace(day=1)
    return out


def _people(me):
    """Employees whose records the viewer may report on."""
    qs = Employee.objects.select_related("user", "department", "manager__user")
    return qs if has(me, P.MANAGE_EMPLOYEES) else qs.filter(manager__user=me)


def _projects(me):
    return visible_projects(me).filter(is_archived=False)


def _scoped_users(me, sees_all: bool):
    return None if sees_all else {me.pk, *report_user_ids(me)}


def _days_in(r: LeaveRequest, start, end) -> float:
    """Days of a leave request that fall inside [start, end]."""
    if r.start_date >= start and r.end_date <= end:
        return float(r.days)
    s, e = max(r.start_date, start), min(r.end_date, end)
    return float(working_days(s, e, False, r.leave_type)) if s <= e else 0.0


def _tenure(e: Employee, today):
    end = min(e.exit_date, today) if e.exit_date else today
    return round(max((end - e.join_date).days, 0) / 365.25, 1)


def _employee_cells(e: Employee):
    return {
        "emp_code": e.emp_code, "name": e.user.full_name, "department": e.department.name if e.department_id else "",
        "designation": e.designation, "manager": e.manager.user.full_name if e.manager_id else "",
        "_link": f"/employees/{e.pk}",
    }


# ---------------------------------------------------------------- 1. employees


@register(key="employees", label="Employees", group="People",
          description="Everyone in scope with role, department, manager, status and tenure.",
          filters=("department", "user"), default_range="",
          options=(option("status", "Status", [("current", "Current employees"), ("active", "Active"), ("notice", "Serving notice"),
                                                ("on_leave", "On long leave"), ("resigned", "Left"), ("all", "Everyone")]),))
def employees(me, f):
    today = timezone.localdate()
    qs = _people(me)
    if f.department:
        qs = qs.filter(department_id=f.department)
    if f.user:
        qs = qs.filter(user_id=f.user)
    everyone = list(qs)
    st = f.options["status"]
    shown = [e for e in everyone if (e.status != Employee.Status.RESIGNED if st == "current" else st == "all" or e.status == st)]
    shown.sort(key=lambda e: e.user.full_name.lower())
    current = [e for e in everyone if e.status != Employee.Status.RESIGNED]
    phone = has(me, P.VIEW_PERSONAL_DETAILS)

    by_dept = defaultdict(int)
    for e in shown:
        by_dept[e.department.name if e.department_id else "—"] += 1
    return {
        "summary": [
            tile("Headcount", len(current)),
            tile("Active", sum(e.status == Employee.Status.ACTIVE for e in current)),
            tile("Serving notice", sum(e.status == Employee.Status.NOTICE for e in current)),
            tile("On long leave", sum(e.status == Employee.Status.ON_LEAVE for e in current)),
            tile("Left", sum(e.status == Employee.Status.RESIGNED for e in everyone)),
            tile("Average tenure", _avg([_tenure(e, today) for e in current]), "number", "years"),
        ],
        "chart": chart(sorted([{"label": k, "count": v} for k, v in by_dept.items()], key=lambda r: -r["count"]),
                       "label", [("count", "Employees")]),
        "columns": [
            C("emp_code", "Employee ID"), C("name", "Name"), C("email", "Email"), *([C("phone", "Phone")] if phone else []),
            C("department", "Department"), C("designation", "Designation"), C("role", "Role"), C("manager", "Manager"),
            C("type", "Employment type"), C("status", "Status"), C("join_date", "Joined", "date"), C("exit_date", "Last day", "date"),
            C("tenure", "Tenure (years)", "number"), C("experience", "Experience (years)", "number"), C("skills", "Skills"),
        ],
        "rows": [{
            **_employee_cells(e), "email": e.user.email, **({"phone": e.phone} if phone else {}),
            "role": e.user.get_role_display(), "type": e.get_employment_type_display(), "status": e.get_status_display(),
            "join_date": e.join_date, "exit_date": e.exit_date, "tenure": _tenure(e, today),
            "experience": float(e.experience_years) if e.experience_years is not None else None, "skills": e.skills,
        } for e in shown],
    }


# ---------------------------------------------------------------- 2. joiners and leavers


@register(key="joiners_leavers", label="Joining and resignations", group="People",
          description="Who joined, resigned and left in the period, with attrition.",
          filters=("date", "department"), default_range="year",
          date_meaning="Joining date, resignation date or last working day in the period")
def joiners_leavers(me, f):
    today = timezone.localdate()
    s, e = f.start, f.end
    qs = _people(me)
    if f.department:
        qs = qs.filter(department_id=f.department)
    rows = []

    def event(kind, when, emp):
        rows.append({
            "event": kind, "date": when, **_employee_cells(emp), "join_date": emp.join_date,
            "resignation_date": emp.resignation_date, "exit_date": emp.exit_date, "reason": emp.exit_reason,
            "tenure": _tenure(emp, today),
        })

    for emp in qs.filter(Q(join_date__range=(s, e)) | Q(resignation_date__range=(s, e)) | Q(exit_date__range=(s, e))):
        if s <= emp.join_date <= e:
            event("Joined", emp.join_date, emp)
        if emp.resignation_date and s <= emp.resignation_date <= e:
            event("Resigned", emp.resignation_date, emp)
        if emp.exit_date and s <= emp.exit_date <= e:
            event("Left" if emp.exit_date <= today else "Leaving", emp.exit_date, emp)
    rows.sort(key=lambda r: (r["date"], r["name"]), reverse=True)

    def headcount(d):
        return qs.filter(join_date__lte=d).filter(Q(exit_date__isnull=True) | Q(exit_date__gte=d)).count()

    joined = sum(r["event"] == "Joined" for r in rows)
    left = sum(r["event"] == "Left" for r in rows)
    avg_head = (headcount(s) + headcount(min(e, today))) / 2
    months = {m: {"label": m.strftime("%b %Y"), "joined": 0, "left": 0} for m in _months(s, e)}
    for r in rows:
        if r["event"] in ("Joined", "Left"):
            months[r["date"].replace(day=1)]["joined" if r["event"] == "Joined" else "left"] += 1
    return {
        "summary": [
            tile("Joined", joined), tile("Resignations", sum(r["event"] == "Resigned" for r in rows)),
            tile("Left", left, hint=f"{sum(r['event'] == 'Leaving' for r in rows)} more leaving in the period"),
            tile("Net change", joined - left), tile("Attrition", _pct(left, avg_head, 1), "percent", "left ÷ average headcount"),
        ],
        "chart": chart(list(months.values()), "label", [("joined", "Joined"), ("left", "Left")]),
        "columns": [
            C("event", "Event"), C("date", "Date", "date"), C("emp_code", "Employee ID"), C("name", "Name"),
            C("department", "Department"), C("designation", "Designation"), C("manager", "Manager"),
            C("join_date", "Joined", "date"), C("resignation_date", "Resigned on", "date"), C("exit_date", "Last day", "date"),
            C("reason", "Reason"), C("tenure", "Tenure (years)", "number"),
        ],
        "rows": rows,
    }


# ---------------------------------------------------------------- 3. departments


@register(key="departments", label="Departments", group="People",
          description="Headcount, movement, open work, hours and leave per department.",
          filters=("date", "department"), date_meaning="Joiners, leavers, hours and leave in the period")
def departments(me, f):
    today = timezone.localdate()
    s, e = f.start, f.end
    depts = Department.objects.select_related("head__user").order_by("name")
    if f.department:
        depts = depts.filter(pk=f.department)
    emps = defaultdict(list)
    for emp in Employee.objects.filter(department__in=depts):
        emps[emp.department_id].append(emp)
    tasks = {
        r["assignee__employee__department"]: r for r in
        Issue.objects.filter(project__in=_projects(me), assignee__employee__department__in=depts).exclude(type__in=NOT_TASKS)
        .exclude(status__in=CLOSED).values("assignee__employee__department").order_by()
        .annotate(open=Count("id"), overdue=Count("id", filter=Q(due_date__lt=today)))
    }
    bugs = dict(
        Bug.objects.filter(issue__project__in=_projects(me), status__in=OPEN_STATES, issue__assignee__employee__department__in=depts)
        .values_list("issue__assignee__employee__department").annotate(n=Count("pk")).order_by()
    )
    hours = dict(
        TimeEntry.objects.filter(date__range=(s, e), user__employee__department__in=depts)
        .values_list("user__employee__department").annotate(m=Sum("minutes")).order_by()
    )
    leave = defaultdict(float)
    for r in LeaveRequest.objects.filter(status="approved", start_date__lte=e, end_date__gte=s,
                                         user__employee__department__in=depts).select_related("leave_type", "user__employee"):
        leave[r.user.employee.department_id] += _days_in(r, s, e)

    rows = []
    for d in depts:
        people = emps[d.pk]
        current = [x for x in people if x.status != Employee.Status.RESIGNED]
        left = sum(1 for x in people if x.exit_date and s <= x.exit_date <= min(e, today))
        head_start = sum(1 for x in people if x.join_date <= s and (not x.exit_date or x.exit_date >= s))
        t = tasks.get(d.pk, {})
        rows.append({
            "department": d.name, "head": d.head.user.full_name if d.head_id else "",
            "headcount": len(current), "active": sum(x.status == Employee.Status.ACTIVE for x in current),
            "notice": sum(x.status == Employee.Status.NOTICE for x in current),
            "long_leave": sum(x.status == Employee.Status.ON_LEAVE for x in current),
            "joined": sum(1 for x in people if s <= x.join_date <= e), "left": left,
            "attrition": _pct(left, (head_start + len(current)) / 2, 1),
            "open_tasks": t.get("open", 0), "overdue_tasks": t.get("overdue", 0), "open_bugs": bugs.get(d.pk, 0),
            "hours": hours.get(d.pk, 0), "leave_days": round(leave[d.pk], 1),
        })
    total = sum(r["headcount"] for r in rows)
    return {
        "summary": [
            tile("Departments", len(rows)), tile("Headcount", total),
            tile("Joined", sum(r["joined"] for r in rows)), tile("Left", sum(r["left"] for r in rows)),
            tile("Largest", max(rows, key=lambda r: r["headcount"])["department"] if rows else "—", "text"),
            tile("Hours logged", sum(r["hours"] for r in rows), "minutes"),
        ],
        "chart": chart([{"label": r["department"], "headcount": r["headcount"], "joined": r["joined"], "left": r["left"]} for r in rows],
                       "label", [("headcount", "Headcount"), ("joined", "Joined"), ("left", "Left")]),
        "columns": [
            C("department", "Department"), C("head", "Head"), C("headcount", "Headcount", "number"), C("active", "Active", "number"),
            C("notice", "Serving notice", "number"), C("long_leave", "On long leave", "number"), C("joined", "Joined", "number"),
            C("left", "Left", "number"), C("attrition", "Attrition", "percent"), C("open_tasks", "Open tasks", "number"),
            C("overdue_tasks", "Overdue tasks", "number"), C("open_bugs", "Open bugs", "number"), C("hours", "Hours logged", "minutes"),
            C("leave_days", "Leave days", "days"),
        ],
        "rows": rows,
    }


# ---------------------------------------------------------------- 4. task completion


def _task_scope(me, f):
    qs = Issue.objects.filter(project__in=_projects(me)).exclude(type__in=NOT_TASKS)
    if f.project:
        qs = qs.filter(project_id=f.project)
    if f.user:
        qs = qs.filter(assignee_id=f.user)
    if f.department:
        qs = qs.filter(assignee__employee__department_id=f.department)
    return qs


@register(key="tasks", label="Task completion", group="Delivery",
          description="Tasks and stories created and completed, on-time rate and cycle time.",
          filters=("date", "project", "user", "department"), date_meaning="Completed (or created) in the period",
          options=(option("show", "Rows", [("completed", "Completed in period"), ("created", "Created in period"),
                                            ("open", "Open now"), ("overdue", "Overdue now")]),))
def tasks(me, f):
    today = timezone.localdate()
    s, e = f.start, f.end
    base = _task_scope(me, f)
    created = base.filter(created_at__date__range=(s, e))
    done = list(base.filter(status=Status.DONE, resolved_at__date__range=(s, e)).only("created_at", "resolved_at", "due_date"))
    on_time = [i for i in done if i.due_date]
    show = f.options["show"]
    rows_qs = {
        "completed": base.filter(status=Status.DONE, resolved_at__date__range=(s, e)).order_by("-resolved_at"),
        "created": created.order_by("-created_at"),
        "open": base.exclude(status__in=CLOSED).order_by("due_date", "-priority"),
        "overdue": base.exclude(status__in=CLOSED).filter(due_date__lt=today).order_by("due_date"),
    }[show].select_related("project", "assignee__employee__department").annotate(logged=Sum("time_entries__minutes"))

    weeks = {w: {"label": w.strftime("%d %b"), "created": 0, "completed": 0} for w in _weeks(s, e)}
    for i in created.only("created_at"):
        weeks[week_start(_day(i.created_at))]["created"] += 1
    for i in done:
        weeks[week_start(_day(i.resolved_at))]["completed"] += 1

    def row(i):
        resolved = _day(i.resolved_at) if i.status == Status.DONE else None
        return {
            "key": i.key, "title": i.title, "project": i.project.name, "type": i.get_type_display(), "priority": i.get_priority_display(),
            "status": i.get_status_display(), "assignee": _name(i.assignee), "department": _dept(i.assignee) if i.assignee_id else "",
            "created": _day(i.created_at), "due": i.due_date, "completed": resolved,
            "on_time": (resolved <= i.due_date) if resolved and i.due_date else None,
            "cycle_days": round((i.resolved_at - i.created_at).total_seconds() / 86400, 1) if resolved else None,
            "estimate": float(i.estimate_hours) if i.estimate_hours is not None else None, "logged": i.logged or 0,
            "_link": f"/issues/{i.pk}",
        }

    return {
        "summary": [
            tile("Created", created.count()), tile("Completed", len(done)),
            tile("Completed on time", _pct(sum(_day(i.resolved_at) <= i.due_date for i in on_time), len(on_time)), "percent",
                 f"of {len(on_time)} with a due date"),
            tile("Average cycle time", _avg([(i.resolved_at - i.created_at).total_seconds() / 86400 for i in done]), "days", "created → completed"),
            tile("Open now", base.exclude(status__in=CLOSED).count()),
            tile("Overdue now", base.exclude(status__in=CLOSED).filter(due_date__lt=today).count()),
        ],
        "chart": chart(list(weeks.values()), "label", [("created", "Created"), ("completed", "Completed")]),
        "columns": [
            C("key", "Key"), C("title", "Title"), C("project", "Project"), C("type", "Type"), C("priority", "Priority"),
            C("status", "Status"), C("assignee", "Assignee"), C("department", "Department"), C("created", "Created", "date"),
            C("due", "Due", "date"), C("completed", "Completed", "date"), C("on_time", "On time", "bool"),
            C("cycle_days", "Cycle time (days)", "number"), C("estimate", "Estimate (h)", "number"), C("logged", "Logged", "minutes"),
        ],
        "rows": (row(i) for i in rows_qs),
    }


# ---------------------------------------------------------------- 5. developer workload


def _workers(me):
    from apps.projects.views import team_user_ids

    roles = [r for r, perms in ROLE_PERMISSIONS.items() if P.WORK_ON_ISSUES in perms]
    people = User.objects.filter(is_active=True, role__in=roles).select_related("employee__department")
    if not (is_admin(me) or has(me, P.MANAGE_ALL_PROJECTS)):
        people = people.filter(pk__in=team_user_ids(me) | {me.pk})
    return people


@register(key="workload", label="Developer workload", group="Delivery",
          description="Open work by stage, overdue, completed and hours per person.",
          filters=("date", "project", "user", "department"), date_meaning="Completed and hours logged in the period")
def workload(me, f):
    today = timezone.localdate()
    s, e = f.start, f.end
    people = _workers(me)
    if f.user:
        people = people.filter(pk=f.user)
    if f.department:
        people = people.filter(employee__department_id=f.department)
    issues = Issue.objects.filter(project__in=_projects(me), assignee__in=people).exclude(type=Issue.Type.EPIC)
    entries = TimeEntry.objects.filter(user__in=people, date__range=(s, e))
    if f.project:
        issues = issues.filter(project_id=f.project)
        entries = entries.filter(project_id=f.project)
    open_q = ~Q(status__in=CLOSED)
    stats = {r["assignee"]: r for r in issues.values("assignee").order_by().annotate(
        open=Count("id", filter=open_q),
        pending=Count("id", filter=Q(status__in=[Status.BACKLOG, Status.TODO])),
        in_progress=Count("id", filter=Q(status=Status.IN_PROGRESS)),
        in_review=Count("id", filter=Q(status=Status.IN_REVIEW)),
        blocked=Count("id", filter=Q(status=Status.BLOCKED)),
        overdue=Count("id", filter=open_q & Q(due_date__lt=today)),
        completed=Count("id", filter=Q(status=Status.DONE, resolved_at__date__range=(s, e))),
        estimate=Sum("estimate_hours", filter=open_q),
        bugs=Count("id", filter=open_q & Q(type=Issue.Type.BUG)),
    )}
    logged = dict(entries.values_list("user").annotate(m=Sum("minutes")).order_by())
    rows = []
    for u in people:
        st = stats.get(u.pk, {})
        r = {
            "name": u.full_name, "department": _dept(u), "role": u.get_role_display(),
            **{k: st.get(k, 0) for k in ("open", "pending", "in_progress", "in_review", "blocked", "overdue", "completed", "bugs")},
            "estimate": float(st.get("estimate") or 0), "logged": logged.get(u.pk, 0),
            "_link": f"/issues?assignee={u.pk}",
        }
        if f.project and not (r["open"] or r["completed"] or r["logged"]):
            continue
        rows.append(r)
    rows.sort(key=lambda r: (-r["open"], r["name"]))
    return {
        "summary": [
            tile("People", len(rows)), tile("Open items", sum(r["open"] for r in rows)),
            tile("Overdue", sum(r["overdue"] for r in rows)), tile("Blocked", sum(r["blocked"] for r in rows)),
            tile("Completed", sum(r["completed"] for r in rows)), tile("Hours logged", sum(r["logged"] for r in rows), "minutes"),
        ],
        "chart": chart([{"label": r["name"], **{k: r[k] for k in ("pending", "in_progress", "in_review", "blocked")}} for r in rows[:20]],
                       "label", [("pending", "To do"), ("in_progress", "In progress"), ("in_review", "In review"), ("blocked", "Blocked")],
                       stacked=True),
        "columns": [
            C("name", "Name"), C("department", "Department"), C("role", "Role"), C("open", "Open", "number"),
            C("pending", "To do", "number"), C("in_progress", "In progress", "number"), C("in_review", "In review", "number"),
            C("blocked", "Blocked", "number"), C("overdue", "Overdue", "number"), C("bugs", "Open bugs", "number"),
            C("estimate", "Open estimate (h)", "number"), C("completed", "Completed", "number"), C("logged", "Hours logged", "minutes"),
        ],
        "rows": rows,
    }


# ---------------------------------------------------------------- 6. QA performance


def _bug_scope(me, f):
    qs = Bug.objects.filter(issue__project__in=_projects(me))
    if f.project:
        qs = qs.filter(issue__project_id=f.project)
    return qs


@register(key="qa", label="QA performance", group="Quality",
          description="Bugs reported, verified and reopened per QA engineer, and time to verify.",
          filters=("date", "project", "user", "department"), date_meaning="Reported, verified or reopened in the period")
def qa(me, f):
    s, e = f.start, f.end
    scope = _bug_scope(me, f)
    testers = User.objects.filter(role__in=[r for r, p in ROLE_PERMISSIONS.items() if P.VERIFY_BUGS in p]).select_related("employee__department")
    if me.role == Role.QA:
        testers = testers.filter(pk=me.pk)  # QA engineers see their own numbers, not their peers'
    if f.user:
        testers = testers.filter(pk=f.user)
    if f.department:
        testers = testers.filter(employee__department_id=f.department)
    ids = {u.pk: u for u in testers}
    stat = defaultdict(lambda: {"reported": 0, "invalid": 0, "verified": 0, "reopened": 0, "waiting": 0, "verify_days": []})
    for b in scope.filter(reported_on__range=(s, e), issue__reporter__in=ids).select_related("issue"):
        row = stat[b.issue.reporter_id]
        row["reported"] += 1
        row["invalid"] += b.status in DISMISS
    for b in scope.filter(status=S.VERIFIED, closed_at__date__range=(s, e), qa_owner__in=ids):
        row = stat[b.qa_owner_id]
        row["verified"] += 1
        if b.fixed_at and b.closed_at:
            row["verify_days"].append((b.closed_at - b.fixed_at).total_seconds() / 86400)
    for actor in Activity.objects.filter(issue__bug__in=scope, action="bug status", detail__endswith="→ Reopened",
                                         created_at__date__range=(s, e), actor__in=ids).values_list("actor", flat=True):
        stat[actor]["reopened"] += 1
    for uid in scope.filter(status__in=[S.FIXED, S.UNDER_QA], qa_owner__in=ids).values_list("qa_owner", flat=True):
        stat[uid]["waiting"] += 1
    rows = []
    for uid, u in ids.items():
        r = stat[uid]
        if not u.is_active and not any(r[k] for k in ("reported", "verified", "reopened", "waiting")):
            continue
        rows.append({
            "name": u.full_name, "department": _dept(u), "reported": r["reported"], "invalid": r["invalid"],
            "invalid_rate": _pct(r["invalid"], r["reported"]), "verified": r["verified"], "reopened": r["reopened"],
            "waiting": r["waiting"], "verify_days": _avg(r["verify_days"]),
        })
    rows.sort(key=lambda r: (-r["verified"], -r["reported"], r["name"]))
    all_days = [d for uid in ids for d in stat[uid]["verify_days"]]
    reported = sum(r["reported"] for r in rows)
    return {
        "summary": [
            tile("Bugs reported", reported), tile("Verified", sum(r["verified"] for r in rows)),
            tile("Fixes reopened", sum(r["reopened"] for r in rows)), tile("Waiting for QA now", sum(r["waiting"] for r in rows)),
            tile("Average time to verify", _avg(all_days), "days", "fixed → verified"),
            tile("Invalid reports", _pct(sum(r["invalid"] for r in rows), reported), "percent", "rejected, duplicate or can't reproduce"),
        ],
        "chart": chart([{"label": r["name"], "reported": r["reported"], "verified": r["verified"], "reopened": r["reopened"]} for r in rows],
                       "label", [("reported", "Reported"), ("verified", "Verified"), ("reopened", "Reopened")]),
        "columns": [
            C("name", "QA engineer"), C("department", "Department"), C("reported", "Reported", "number"),
            C("invalid", "Invalid", "number"), C("invalid_rate", "Invalid rate", "percent"), C("verified", "Verified", "number"),
            C("reopened", "Fixes reopened", "number"), C("waiting", "Waiting now", "number"), C("verify_days", "Avg days to verify", "number"),
        ],
        "rows": rows,
    }


# ---------------------------------------------------------------- 7. bug resolution


@register(key="bugs", label="Bug resolution", group="Quality",
          description="Bugs reported and closed, resolution time, reopens and severity.",
          filters=("date", "project", "user", "department"), date_meaning="Reported (or closed) in the period",
          options=(option("show", "Rows", [("reported", "Reported in period"), ("closed", "Closed in period"), ("open", "Open now")]),))
def bugs(me, f):
    s, e = f.start, f.end
    scope = _bug_scope(me, f)
    if f.user:
        scope = scope.filter(issue__assignee_id=f.user)
    if f.department:
        scope = scope.filter(issue__assignee__employee__department_id=f.department)
    reported = scope.filter(reported_on__range=(s, e))
    closed = list(scope.filter(status=S.VERIFIED, closed_at__date__range=(s, e)).select_related("issue"))
    dismissed = scope.filter(status__in=DISMISS, closed_at__date__range=(s, e)).count()
    open_ = scope.filter(status__in=OPEN_STATES)

    def days(b):
        return round((b.closed_at - b.issue.created_at).total_seconds() / 86400, 1) if b.closed_at and b.status == S.VERIFIED else None

    show = f.options["show"]
    rows_qs = {"reported": reported.order_by("-reported_on"), "closed": scope.filter(status=S.VERIFIED, closed_at__date__range=(s, e)).order_by("-closed_at"),
               "open": open_.order_by("severity", "issue__due_date")}[show]
    rows_qs = rows_qs.select_related("issue__project", "issue__module", "issue__assignee__employee__department", "qa_owner")
    sev = {k: {"label": str(lbl), "reported": 0, "closed": 0, "open": 0} for k, lbl in Bug.Severity.choices}
    for k, n in reported.values_list("severity").annotate(n=Count("pk")).order_by():
        sev[k]["reported"] = n
    for b in closed:
        sev[b.severity]["closed"] += 1
    for k, n in open_.values_list("severity").annotate(n=Count("pk")).order_by():
        sev[k]["open"] = n
    closed_days = [(b.closed_at - b.issue.created_at).total_seconds() / 86400 for b in closed]
    return {
        "summary": [
            tile("Reported", reported.count()), tile("Closed (verified)", len(closed), hint=f"{dismissed} rejected / duplicate / can't reproduce"),
            tile("Average resolution", _avg(closed_days), "days", "reported → verified"),
            tile("Reopen rate", _pct(sum(b.reopen_count > 0 for b in closed), len(closed)), "percent", "closed bugs reopened at least once"),
            tile("Open now", open_.count()), tile("Critical open", open_.filter(severity="critical").count()),
        ],
        "chart": chart(list(sev.values()), "label", [("reported", "Reported"), ("closed", "Closed"), ("open", "Open now")]),
        "columns": [
            C("code", "Bug ID"), C("title", "Title"), C("project", "Project"), C("module", "Module"), C("severity", "Severity"),
            C("status", "Status"), C("developer", "Developer"), C("department", "Department"), C("qa", "QA"),
            C("reported", "Reported", "date"), C("fixed", "Fixed", "date"), C("closed", "Closed", "date"),
            C("resolution_days", "Resolution (days)", "number"), C("reopens", "Reopens", "number"),
        ],
        "rows": ({
            "code": b.code, "title": b.issue.title, "project": b.issue.project.name, "module": b.issue.module.name if b.issue.module_id else "",
            "severity": b.get_severity_display(), "status": b.get_status_display(), "developer": _name(b.issue.assignee),
            "department": _dept(b.issue.assignee) if b.issue.assignee_id else "", "qa": _name(b.qa_owner),
            "reported": b.reported_on, "fixed": _day(b.fixed_at), "closed": _day(b.closed_at), "resolution_days": days(b),
            "reopens": b.reopen_count, "_link": f"/issues/{b.issue_id}",
        } for b in rows_qs),
    }


# ---------------------------------------------------------------- 8. project progress


def schedule(p: Project, progress: int, today) -> tuple[str, int | None]:
    """('Completed' | 'Cancelled' | 'Delayed' | 'At risk' | 'On track' | 'No target date', time elapsed %)."""
    elapsed = None
    if p.start_date and p.target_date and p.target_date > p.start_date:
        elapsed = max(0, min(100, round((today - p.start_date).days * 100 / (p.target_date - p.start_date).days)))
    if p.status in (Project.State.COMPLETED, Project.State.CANCELLED):
        return p.get_status_display(), elapsed
    if p.target_date and p.target_date < today:
        return "Delayed", elapsed
    if not p.target_date:
        return "No target date", elapsed
    if elapsed is not None and elapsed - progress > 20:
        return "At risk", elapsed
    return "On track", elapsed


def project_stats(projects, start=None, end=None):
    """Per project id: top-level progress, task and bug counts, and hours/completions in the period."""
    today = timezone.localdate()
    top = Q(parent__isnull=True) & ~Q(type=Issue.Type.BUG)
    open_q = ~Q(status__in=CLOSED)
    agg = dict(
        top=Count("id", filter=top), top_done=Count("id", filter=top & Q(status=Status.DONE)),
        top_cancelled=Count("id", filter=top & Q(status=Status.CANCELLED)),
        tasks=Count("id", filter=~Q(type__in=NOT_TASKS)),
        open=Count("id", filter=open_q & ~Q(type__in=NOT_TASKS)),
        overdue=Count("id", filter=open_q & ~Q(type__in=NOT_TASKS) & Q(due_date__lt=today)),
        done=Count("id", filter=Q(status=Status.DONE) & ~Q(type__in=NOT_TASKS)),
    )
    if start:
        agg["done_period"] = Count("id", filter=Q(status=Status.DONE, resolved_at__date__range=(start, end)) & ~Q(type__in=NOT_TASKS))
    out = {r["project"]: r for r in Issue.objects.filter(project__in=projects).values("project").order_by().annotate(**agg)}
    for r in out.values():
        total = r["top"] - r["top_cancelled"]
        r["progress"] = round(r["top_done"] * 100 / total) if total > 0 else 0
    bugs = Bug.objects.filter(issue__project__in=projects, status__in=OPEN_STATES).values("issue__project").order_by().annotate(
        n=Count("pk"), critical=Count("pk", filter=Q(severity="critical")))
    for b in bugs:
        out.setdefault(b["issue__project"], {})
        out[b["issue__project"]].update(open_bugs=b["n"], critical_bugs=b["critical"])
    if start:
        for pid, m in TimeEntry.objects.filter(project__in=projects, date__range=(start, end)).values_list("project").annotate(m=Sum("minutes")).order_by():
            out.setdefault(pid, {})["hours"] = m
    return out


@register(key="projects", label="Project progress", group="Delivery",
          description="Progress against schedule, delays, open work and hours per project.",
          filters=("date", "project"), date_meaning="Tasks completed and hours logged in the period",
          options=(option("status", "Projects", [("open", "Not finished"), ("all", "All"), ("completed", "Completed"), ("delayed", "Delayed or at risk")]),))
def projects(me, f):
    today = timezone.localdate()
    qs = _projects(me).select_related("lead")
    if f.project:
        qs = qs.filter(pk=f.project)
    stats = project_stats(qs, f.start, f.end)
    rows = []
    for p in qs.order_by("name"):
        st = stats.get(p.pk, {})
        sched, elapsed = schedule(p, st.get("progress", 0), today)
        rows.append({
            "key": p.key, "name": p.name, "status": p.get_status_display(), "lead": _name(p.lead), "start": p.start_date,
            "target": p.target_date, "progress": st.get("progress", 0), "elapsed": elapsed, "schedule": sched,
            "days_late": (today - p.target_date).days if sched == "Delayed" else None,
            **{k: st.get(k, 0) for k in ("tasks", "done", "open", "overdue", "open_bugs", "critical_bugs", "done_period", "hours")},
            "_link": f"/projects/{p.pk}", "_finished": p.status in (Project.State.COMPLETED, Project.State.CANCELLED),
        })
    unfinished = [r for r in rows if not r["_finished"]]
    show = f.options["status"]
    shown = {"all": rows, "open": unfinished, "completed": [r for r in rows if r["status"] == "Completed"],
             "delayed": [r for r in rows if r["schedule"] in ("Delayed", "At risk")]}[show]
    for r in rows:
        r.pop("_finished")
    return {
        "summary": [
            tile("Active", sum(r["status"] == "Active" for r in rows)), tile("Completed", sum(r["status"] == "Completed" for r in rows)),
            tile("Delayed", sum(r["schedule"] == "Delayed" for r in rows), hint="past the target date"),
            tile("At risk", sum(r["schedule"] == "At risk" for r in rows), hint="progress >20 points behind time elapsed"),
            tile("Average progress", _avg([r["progress"] for r in unfinished], 0), "percent", "unfinished projects"),
            tile("Hours logged", sum(r["hours"] for r in rows), "minutes"),
        ],
        "chart": chart([{"label": r["key"], "progress": r["progress"], "elapsed": r["elapsed"] or 0} for r in shown[:30]],
                       "label", [("progress", "Progress %"), ("elapsed", "Time elapsed %")]),
        "columns": [
            C("key", "Key"), C("name", "Project"), C("status", "Status"), C("lead", "Lead"), C("start", "Start", "date"),
            C("target", "Target", "date"), C("progress", "Progress", "percent"), C("elapsed", "Time elapsed", "percent"),
            C("schedule", "Schedule"), C("days_late", "Days late", "number"), C("tasks", "Tasks", "number"),
            C("done", "Completed", "number"), C("open", "Open", "number"), C("overdue", "Overdue", "number"),
            C("open_bugs", "Open bugs", "number"), C("critical_bugs", "Critical bugs", "number"),
            C("done_period", "Completed in period", "number"), C("hours", "Hours in period", "minutes"),
        ],
        "rows": shown,
    }


# ---------------------------------------------------------------- 9. working hours


def expected_minutes(user, start, end, off=None) -> int:
    """Working minutes expected from someone between start and end (their employment only), minus days off."""
    from apps.timesheets.services import days_off

    emp = getattr(user, "employee", None)
    s = max(start, emp.join_date) if emp else start
    e = min(end, emp.exit_date) if emp and emp.exit_date else end
    if s > e:
        return 0
    off = off if off is not None else days_off(user, s, e)
    total, d = 0.0, s
    while d <= e:
        total += 1 - off.get(d, {"fraction": 0})["fraction"]
        d += timedelta(days=1)
    return round(total * DAY_MINUTES)


@register(key="time", label="Working hours", group="Time and leave",
          description="Hours logged against expected hours, billable share and timesheet status.",
          filters=("date", "project", "user", "department"), date_meaning="Hours logged in the period",
          options=(option("group", "Group by", [("person", "Person"), ("project", "Project"), ("entry", "Each entry")]),))
def time(me, f):
    from apps.timesheets.services import days_off

    today = timezone.localdate()
    s, e = f.start, f.end
    allowed = _scoped_users(me, sees_all_time(me))
    entries = TimeEntry.objects.filter(date__range=(s, e))
    if allowed is not None:
        entries = entries.filter(user_id__in=allowed)
    if f.project:
        entries = entries.filter(project_id=f.project)
    if f.user:
        entries = entries.filter(user_id=f.user)
    if f.department:
        entries = entries.filter(user__employee__department_id=f.department)
    total = entries.aggregate(m=Sum("minutes"), b=Sum("minutes", filter=Q(billable=True)))
    logged, billable = total["m"] or 0, total["b"] or 0
    group = f.options["group"]

    # People: everyone in scope who logs time, plus anyone with entries.
    loggers = [r for r, perms in ROLE_PERMISSIONS.items() if P.LOG_TIME in perms]
    people = User.objects.filter(Q(is_active=True, role__in=loggers) | Q(pk__in=entries.values("user"))).select_related("employee__department").distinct()
    if allowed is not None:
        people = people.filter(pk__in=allowed)
    if f.user:
        people = people.filter(pk=f.user)
    if f.department:
        people = people.filter(employee__department_id=f.department)
    if f.project:
        people = people.filter(pk__in=entries.values("user"))
    people = list(people)
    sheets = defaultdict(dict)
    for t in Timesheet.objects.filter(user__in=people, week_start__range=(week_start(s), e)):
        sheets[t.user_id][t.week_start] = t.status
    per_user = {r["user"]: r for r in entries.values("user").order_by().annotate(m=Sum("minutes"), b=Sum("minutes", filter=Q(billable=True)))}
    person_rows = []
    for u in people:
        emp = getattr(u, "employee", None)
        off = days_off(u, week_start(s), e + timedelta(days=6))
        expected = expected_minutes(u, s, e, off)
        counts = defaultdict(int)
        for w in _weeks(s, e):
            if w + timedelta(days=6) >= today:
                continue  # the current week isn't due yet
            st = sheets[u.pk].get(w)
            if st:
                counts[st] += 1
            elif expected_minutes(u, w, w + timedelta(days=6), off) > 0 and (not emp or emp.join_date <= w + timedelta(days=6)):
                counts["missing"] += 1
        m = per_user.get(u.pk, {})
        person_rows.append({
            "name": u.full_name, "department": _dept(u), "logged": m.get("m") or 0, "billable": m.get("b") or 0,
            "non_billable": (m.get("m") or 0) - (m.get("b") or 0), "expected": expected,
            "utilisation": _pct(m.get("m") or 0, expected), "approved": counts["approved"], "pending": counts["submitted"],
            "returned": counts["rejected"], "missing": counts["missing"] + counts["draft"],
        })
    person_rows.sort(key=lambda r: (-r["logged"], r["name"]))
    expected_total = sum(r["expected"] for r in person_rows)
    summary = [
        tile("Hours logged", logged, "minutes"), tile("Billable", _pct(billable, logged), "percent", "of logged hours"),
        tile("Expected", expected_total, "minutes", "8h per working day, minus leave and holidays"),
        tile("Utilisation", _pct(sum(r["logged"] for r in person_rows), expected_total), "percent", "logged ÷ expected"),
        tile("Timesheets waiting", sum(r["pending"] for r in person_rows), hint="submitted, not yet approved"),
        tile("Timesheets missing", sum(r["missing"] for r in person_rows), hint="past weeks not submitted"),
    ]
    if group == "person":
        return {
            "summary": summary,
            "chart": chart([{"label": r["name"], "logged": r["logged"], "expected": r["expected"]} for r in person_rows[:25]],
                           "label", [("logged", "Logged"), ("expected", "Expected")], unit="minutes"),
            "columns": [
                C("name", "Name"), C("department", "Department"), C("logged", "Logged", "minutes"), C("billable", "Billable", "minutes"),
                C("non_billable", "Non-billable", "minutes"), C("expected", "Expected", "minutes"), C("utilisation", "Utilisation", "percent"),
                C("approved", "Weeks approved", "number"), C("pending", "Weeks waiting", "number"), C("returned", "Weeks returned", "number"),
                C("missing", "Weeks missing", "number"),
            ],
            "rows": person_rows,
        }
    if group == "project":
        rows = [{
            "project": r["project__name"] or "No project", "logged": r["m"], "billable": r["b"] or 0, "non_billable": r["m"] - (r["b"] or 0),
            "people": r["people"], "entries": r["n"],
        } for r in entries.values("project__name").order_by().annotate(
            m=Sum("minutes"), b=Sum("minutes", filter=Q(billable=True)), people=Count("user", distinct=True), n=Count("id"))]
        rows.sort(key=lambda r: -r["logged"])
        return {
            "summary": summary,
            "chart": chart([{"label": r["project"], "billable": r["billable"], "non_billable": r["non_billable"]} for r in rows[:25]],
                           "label", [("billable", "Billable"), ("non_billable", "Non-billable")], stacked=True, unit="minutes"),
            "columns": [C("project", "Project"), C("logged", "Logged", "minutes"), C("billable", "Billable", "minutes"),
                        C("non_billable", "Non-billable", "minutes"), C("people", "People", "number"), C("entries", "Entries", "number")],
            "rows": rows,
        }
    status = {(uid, w): st for uid, by_week in sheets.items() for w, st in by_week.items()}
    labels = dict(Timesheet.Status.choices)
    return {
        "summary": summary,
        "chart": None,
        "columns": [
            C("date", "Date", "date"), C("name", "Name"), C("department", "Department"), C("project", "Project"), C("issue", "Issue"),
            C("description", "Description"), C("minutes", "Time", "minutes"), C("billable", "Billable", "bool"), C("timesheet", "Timesheet"),
        ],
        "rows": ({
            "date": t.date, "name": t.user.full_name, "department": _dept(t.user), "project": t.project.name if t.project_id else "",
            "issue": t.issue.key if t.issue_id else "", "description": t.description, "minutes": t.minutes, "billable": t.billable,
            "timesheet": str(labels.get(status.get((t.user_id, week_start(t.date)), "draft"), "")),
        } for t in entries.select_related("user__employee__department", "project", "issue__project").order_by("-date", "user__first_name")),
    }


# ---------------------------------------------------------------- 10. leave


@register(key="leave", label="Leave", group="Time and leave",
          description="Leave requests and days taken by type, person and department.",
          filters=("date", "user", "department"), default_range="whole_year", date_meaning="Leave dates overlapping the period",
          options=(option("group", "Group by", [("request", "Each request"), ("person", "Person")]),
                   option("status", "Status", [("all", "Any status"), ("approved", "Approved"), ("pending", "Pending"),
                                                ("rejected", "Rejected"), ("cancelled", "Cancelled")])))
def leave(me, f):
    today = timezone.localdate()
    s, e = f.start, f.end
    allowed = _scoped_users(me, sees_all_leave(me))
    qs = LeaveRequest.objects.filter(start_date__lte=e, end_date__gte=s).select_related(
        "user__employee__department", "leave_type", "approver", "cancelled_by")
    if allowed is not None:
        qs = qs.filter(user_id__in=allowed)
    if f.user:
        qs = qs.filter(user_id=f.user)
    if f.department:
        qs = qs.filter(user__employee__department_id=f.department)
    status = f.options["status"]
    shown = qs if status == "all" else qs.filter(status=status)
    approved = [r for r in qs if r.status == "approved"]
    types = list(LeaveType.objects.order_by("name"))
    by_type = {t.pk: 0.0 for t in types}
    for r in approved:
        by_type[r.leave_type_id] += _days_in(r, s, e)
    summary = [
        tile("Days taken", round(sum(by_type.values()), 1), "days", "approved, inside the period"),
        tile("Approved requests", len(approved)), tile("Pending", sum(r.status == "pending" for r in qs)),
        tile("Rejected", sum(r.status == "rejected" for r in qs)),
        tile("Away today", len({r.user_id for r in approved if r.start_date <= today <= r.end_date})),
        tile("Exceptions approved", sum(r.override for r in approved), hint="outside the leave policy"),
    ]
    the_chart = chart([{"label": t.name, "days": round(by_type[t.pk], 1)} for t in types if by_type[t.pk]], "label", [("days", "Days")])
    if f.options["group"] == "person":
        people = defaultdict(lambda: {t.pk: 0.0 for t in types})
        users = {}
        for r in shown:
            if r.status in ("approved", "pending") or status != "all":
                people[r.user_id][r.leave_type_id] += _days_in(r, s, e)
                users[r.user_id] = r.user
        rows = []
        for uid, per in people.items():
            u = users[uid]
            rows.append({"name": u.full_name, "department": _dept(u), **{f"t{t.pk}": round(per[t.pk], 1) for t in types},
                         "total": round(sum(per.values()), 1)})
        rows.sort(key=lambda r: (-r["total"], r["name"]))
        return {
            "summary": summary, "chart": the_chart,
            "notes": ["Counts approved and pending days inside the period." if status == "all" else f"Counts {status} days inside the period."],
            "columns": [C("name", "Name"), C("department", "Department"), *[C(f"t{t.pk}", t.name, "days") for t in types if any(r[f"t{t.pk}"] for r in rows)],
                        C("total", "Total", "days")],
            "rows": rows,
        }
    return {
        "summary": summary, "chart": the_chart,
        "columns": [
            C("name", "Name"), C("department", "Department"), C("type", "Type"), C("start", "From", "date"), C("end", "To", "date"),
            C("half", "Half day"), C("days", "Days", "days"), C("status", "Status"), C("applied", "Applied", "date"),
            C("decided_by", "Decided by"), C("decided", "Decided", "date"), C("note", "Decision note"),
            C("exceptions", "Policy exceptions"), C("override", "Approved as exception", "bool"),
        ],
        "rows": ({
            "name": r.user.full_name, "department": _dept(r.user), "type": r.leave_type.name, "start": r.start_date, "end": r.end_date,
            "half": r.get_half_day_part_display() if r.half_day else "", "days": float(r.days), "status": r.get_status_display(),
            "applied": _day(r.created_at), "decided_by": _name(r.approver or r.cancelled_by), "decided": _day(r.decided_at or r.cancelled_at),
            "note": r.decision_note, "exceptions": "; ".join(x.get("message", x.get("code", "")) for x in r.exceptions or []),
            "override": r.override,
        } for r in shown.order_by("-start_date")),
    }


# ---------------------------------------------------------------- output


def run(rep: Report, me, f: Filters) -> dict:
    out = rep.build(me, f)
    out.setdefault("chart", None)
    out.setdefault("notes", [])
    return out


def _cell(v, kind):
    if v is None:
        return ""
    if kind == "minutes":
        return round(v / 60, 2)
    if kind == "bool":
        return "Yes" if v else "No"
    if isinstance(v, Date):
        return v.isoformat()
    if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + v  # stop spreadsheets running cell text as a formula
    return v


class _Echo:
    def write(self, value):
        return value


def csv_lines(result: dict):
    cols = result["columns"]
    w = csv.writer(_Echo())
    yield "﻿"  # so Excel reads UTF-8 names correctly
    yield w.writerow([c["label"] + (" (h)" if c["kind"] == "minutes" else "") for c in cols])
    for row in result["rows"]:
        yield w.writerow([_cell(row.get(c["key"]), c["kind"]) for c in cols])
