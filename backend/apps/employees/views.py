import csv

import django_filters
from django.db.models import Count, Q
from django.http import HttpResponse
from django.utils import timezone
from rest_framework import status, viewsets
from rest_framework.decorators import action
from rest_framework.exceptions import NotFound, PermissionDenied, ValidationError
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.accounts.models import Role
from apps.accounts.permissions import HasPerm
from apps.accounts.rbac import P, has
from apps.accounts.services import send_invite
from apps.notifications.services import notify, people_admins

from . import access, services
from .models import Department, Employee, EmployeeHistory
from .serializers import (
    DepartmentSerializer, EmployeeHistorySerializer, EmployeeSerializer, OffboardSerializer, OwnProfileSerializer,
    ResignationSerializer,
)


class DepartmentViewSet(viewsets.ModelViewSet):
    serializer_class = DepartmentSerializer
    permission_classes = [HasPerm(P.MANAGE_DEPARTMENTS, read_only_for_all=True)]
    search_fields = ["name"]
    pagination_class = None

    def get_queryset(self):
        return Department.objects.select_related("head__user").annotate(
            employee_count=Count("employees", filter=~Q(employees__status=Employee.Status.RESIGNED))
        )

    def destroy(self, request, *args, **kwargs):
        department = self.get_object()
        if department.employees.exists():
            return Response(
                {"detail": "Move or offboard this department's employees first."},
                status=status.HTTP_400_BAD_REQUEST,
            )
        return super().destroy(request, *args, **kwargs)


class EmployeeFilter(django_filters.FilterSet):
    status = django_filters.CharFilter(method="filter_status", help_text="A status, or 'current' for everyone still here")
    no_manager = django_filters.BooleanFilter(method="filter_no_manager", help_text="Super admins sit at the top, so they're left out")
    role = django_filters.CharFilter(field_name="user__role")
    joined_from = django_filters.DateFilter(field_name="join_date", lookup_expr="gte")
    joined_to = django_filters.DateFilter(field_name="join_date", lookup_expr="lte")

    class Meta:
        model = Employee
        fields = ["department", "manager", "employment_type", "user__role"]

    def filter_no_manager(self, qs, name, value):
        if value:
            return qs.filter(manager__isnull=True).exclude(user__role=Role.SUPER_ADMIN)
        return qs.filter(manager__isnull=False)

    def filter_status(self, qs, name, value):
        if value == "current":
            return qs.exclude(status=Employee.Status.RESIGNED)
        return qs.filter(status=value)


class EmployeeViewSet(viewsets.ModelViewSet):
    """
    Employee records. Everyone can read the directory (private fields are blanked per viewer);
    HR and admins change records. People who have left are visible to HR and admins only.
    Records are never deleted: DELETE offboards.
    """

    serializer_class = EmployeeSerializer
    permission_classes = [HasPerm(P.MANAGE_EMPLOYEES, read_only_for_all=True)]
    filterset_class = EmployeeFilter
    search_fields = ["emp_code", "user__first_name", "user__last_name", "user__email", "designation", "skills"]
    ordering_fields = ["emp_code", "join_date", "user__first_name", "user__last_name", "designation", "department__name", "status"]
    ordering = ["emp_code"]

    def get_queryset(self):
        qs = (
            Employee.objects.select_related("user", "department", "manager__user")
            .prefetch_related("user__projects")
            .annotate(reports_count=Count("reports", filter=~Q(reports__status=Employee.Status.RESIGNED), distinct=True))
        )
        if not access.sees_former_employees(self.request.user):
            qs = qs.exclude(status=Employee.Status.RESIGNED)
        return qs

    def perform_create(self, serializer):
        employee = serializer.save()
        actor = self.request.user
        services.record_joined(employee, actor)
        send_invite(employee.user)
        notify(
            employee.user, "welcome",
            "Welcome to the team!",
            message=f"You joined {employee.department.name} as {employee.designation}.",
            link="/profile", actor=actor,
        )
        for admin in people_admins().exclude(pk=employee.user.pk):
            notify(admin, "employee_registered", f"{employee.user.full_name} was registered",
                   message=f"{employee.designation}, {employee.department.name} · starts {employee.join_date:%d %b %Y}.",
                   link=f"/employees/{employee.id}", actor=actor)
        if employee.manager:
            notify(
                employee.manager.user, "team_member_joined",
                f"{employee.user.full_name} joined your team",
                message=f"{employee.designation}, starting {employee.join_date:%d %b %Y}.",
                link=f"/employees/{employee.id}", actor=actor,
            )

    def perform_update(self, serializer):
        before = services.snapshot(Employee.objects.select_related("user", "department", "manager__user").get(pk=serializer.instance.pk))
        effective = serializer.validated_data.get("effective_date")
        employee = serializer.save()
        actor = self.request.user
        changed = services.record_changes(employee, before, actor, effective)
        Kind = EmployeeHistory.Kind

        if Kind.MANAGER in changed and employee.manager:
            notify(employee.user, "manager_changed", f"Your manager is now {employee.manager.user.full_name}",
                   link="/profile", actor=actor)
            notify(employee.manager.user, "team_member_joined", f"{employee.user.full_name} now reports to you",
                   link=f"/employees/{employee.id}", actor=actor)
        if Kind.ROLE in changed:
            notify(employee.user, "role_changed", f"Your role changed to {employee.user.get_role_display()}",
                   link="/profile", actor=actor)
        if Kind.DEPARTMENT in changed or Kind.DESIGNATION in changed:
            notify(employee.user, "job_changed", f"You're now {employee.designation}, {employee.department.name}",
                   message=f"From {effective:%d %b %Y}." if effective else "", link="/profile", actor=actor)

    def _guard_lifecycle(self, employee):
        """Resign / offboard: HR or admin, never on yourself, super admins only by a super admin."""
        user = self.request.user
        if employee.user.role == Role.SUPER_ADMIN and not has(user, P.GRANT_SUPER_ADMIN):
            raise PermissionDenied("Only a super admin can offboard a super admin.")
        if employee.user_id == user.pk:
            raise ValidationError({"detail": "You can't do this to your own record."})
        if employee.status == Employee.Status.RESIGNED:
            raise ValidationError({"detail": f"{employee.user.full_name} has already left."})

    def destroy(self, request, *args, **kwargs):
        """Offboard instead of deleting, with the default handover. Kept for older clients."""
        employee = self.get_object()
        try:
            self._guard_lifecycle(employee)
        except ValidationError as e:
            return Response(e.detail, status=400)
        services.offboard(employee, request.user)
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=True, methods=["get", "post"])
    def offboard(self, request, pk=None):
        """GET: what leaving affects. POST {exit_date?, new_manager?, unassign_issues?, reason?}: offboard."""
        employee = self.get_object()
        if not has(request.user, P.MANAGE_EMPLOYEES):
            raise PermissionDenied("Only HR and admins can offboard people.")
        if request.method == "GET":
            return Response(services.offboarding_impact(employee))
        self._guard_lifecycle(employee)
        s = OffboardSerializer(data=request.data, context={"employee": employee})
        s.is_valid(raise_exception=True)
        summary = services.offboard(employee, request.user, **s.validated_data)
        employee.refresh_from_db()
        return Response({"employee": self.get_serializer(self.get_queryset().get(pk=employee.pk)).data, **summary})

    @action(detail=True, methods=["post"])
    def resign(self, request, pk=None):
        """Record a resignation: {resignation_date?, exit_date, reason?}. They keep working until offboarded."""
        employee = self.get_object()
        self._guard_lifecycle(employee)
        if employee.status == Employee.Status.NOTICE:
            raise ValidationError({"detail": "A resignation is already recorded. Withdraw it first to change it."})
        s = ResignationSerializer(data=request.data, context={"employee": employee})
        s.is_valid(raise_exception=True)
        services.resign(employee, request.user, **s.validated_data)
        return Response(self.get_serializer(self.get_queryset().get(pk=employee.pk)).data)

    @action(detail=True, methods=["post"], url_path="withdraw-resignation")
    def withdraw_resignation(self, request, pk=None):
        employee = self.get_object()
        self._guard_lifecycle(employee)
        if employee.status != Employee.Status.NOTICE:
            raise ValidationError({"detail": "There's no resignation to withdraw."})
        services.withdraw_resignation(employee, request.user)
        return Response(self.get_serializer(self.get_queryset().get(pk=employee.pk)).data)

    @action(detail=True, methods=["get"])
    def history(self, request, pk=None):
        employee = self.get_object()
        if not access.sees_history(request.user, employee):
            raise PermissionDenied("You can't see this person's history.")
        qs = employee.history.select_related("changed_by")
        return Response(EmployeeHistorySerializer(qs, many=True).data)

    @action(detail=False, methods=["get", "patch"], permission_classes=[IsAuthenticated])
    def me(self, request):
        """Your own record. PATCH (JSON or multipart) updates the parts you look after yourself."""
        employee = getattr(request.user, "employee", None)
        if employee is None:
            raise NotFound("You don't have an employee record.")
        if request.method == "PATCH":
            s = OwnProfileSerializer(employee, data=request.data, partial=True)
            s.is_valid(raise_exception=True)
            s.save()
        return Response(self.get_serializer(self.get_queryset().get(pk=employee.pk)).data)

    @action(detail=False, methods=["get"], permission_classes=[HasPerm(P.MANAGE_EMPLOYEES)])
    def export(self, request):
        """CSV of the current list (same filters, search and sorting as the list)."""
        qs = self.filter_queryset(self.get_queryset())
        response = HttpResponse(content_type="text/csv; charset=utf-8")
        response["Content-Disposition"] = f'attachment; filename="employees-{timezone.localdate():%Y-%m-%d}.csv"'
        response.write("\ufeff")  # so Excel reads UTF-8 names correctly
        w = csv.writer(response)
        w.writerow(["Employee ID", "First name", "Last name", "Email", "Mobile", "Department", "Designation", "Role",
                    "Reporting manager", "Employment type", "Status", "Joining date", "Resignation date", "Exit date",
                    "Experience before joining (years)", "Skills"])
        for e in qs:
            w.writerow([
                e.emp_code, e.user.first_name, e.user.last_name, e.user.email, e.phone, e.department.name, e.designation,
                e.user.get_role_display(), e.manager.user.full_name if e.manager_id else "", e.get_employment_type_display(),
                e.get_status_display(), e.join_date, e.resignation_date or "", e.exit_date or "", e.experience_years, e.skills,
            ])
        return response

    @action(detail=False, methods=["get"], permission_classes=[HasPerm(P.MANAGE_EMPLOYEES)])
    def overview(self, request):
        """The HR / admin employee dashboard."""
        return Response(employee_overview(timezone.localdate()))

    @action(detail=True, methods=["post"], url_path="resend-invite")
    def resend_invite(self, request, pk=None):
        employee = self.get_object()
        if employee.user.has_usable_password():
            return Response({"detail": "This employee has already set a password."}, status=400)
        send_invite(employee.user)
        return Response({"detail": "Invite sent."})


def _mini(e, **extra):
    return {"id": e.id, "name": e.user.full_name, "designation": e.designation, "department": e.department.name,
            "photo": e.photo.url if e.photo else None, **extra}


def _next_anniversary(join, today):
    for year in (today.year, today.year + 1):
        try:
            d = join.replace(year=year)
        except ValueError:  # 29 Feb in a non-leap year
            d = join.replace(year=year, day=28)
        if d >= today:
            return d
    return None


def employee_overview(today):
    from apps.leave.models import LeaveRequest

    everyone = Employee.objects.select_related("user", "department", "manager__user")
    current = everyone.exclude(status=Employee.Status.RESIGNED)
    month_start = today.replace(day=1)

    on_leave_ids = set(LeaveRequest.objects.filter(status="approved", start_date__lte=today, end_date__gte=today)
                       .values_list("user_id", flat=True))
    on_leave = [e for e in current if e.user_id in on_leave_ids or e.status == Employee.Status.ON_LEAVE]

    anniversaries = []
    for e in current.filter(join_date__lt=today):
        nxt = _next_anniversary(e.join_date, today)
        years = nxt.year - e.join_date.year if nxt else 0
        if nxt and years >= 1 and (nxt - today).days <= 30:
            anniversaries.append(_mini(e, date=nxt.isoformat(), years=years))
    anniversaries.sort(key=lambda a: a["date"])

    roles = dict(current.values_list("user__role").annotate(n=Count("id")).order_by())
    types = dict(current.values_list("employment_type").annotate(n=Count("id")).order_by())
    no_manager = current.filter(manager__isnull=True).exclude(user__role=Role.SUPER_ADMIN)
    left = everyone.filter(status=Employee.Status.RESIGNED)

    return {
        "totals": {
            "total": current.count(),
            "active": current.filter(status=Employee.Status.ACTIVE).count(),
            "on_leave_today": len(on_leave),
            "new_this_month": current.filter(join_date__gte=month_start, join_date__lte=today).count(),
            "serving_notice": current.filter(status=Employee.Status.NOTICE).count(),
            "left_this_year": left.filter(exit_date__year=today.year).count(),
            "left_total": left.count(),
            "without_manager": no_manager.count(),
            "pending_invites": current.filter(user__password__startswith="!").count(),
            "upcoming_joiners": current.filter(join_date__gt=today).count(),
        },
        "by_department": [
            {"id": d.id, "name": d.name, "count": d.n}
            for d in Department.objects.annotate(n=Count("employees", filter=~Q(employees__status=Employee.Status.RESIGNED))).order_by("-n", "name")
        ],
        "by_role": [{"role": k, "label": str(lbl), "count": roles.get(k, 0)} for k, lbl in Role.choices],
        "by_employment_type": [{"type": k, "label": str(lbl), "count": types.get(k, 0)} for k, lbl in Employee.EmploymentType.choices],
        "on_leave_today": [_mini(e) for e in on_leave[:8]],
        "new_joiners": [_mini(e, date=e.join_date.isoformat())
                        for e in current.filter(join_date__gte=month_start, join_date__lte=today).order_by("-join_date")[:8]],
        "upcoming_joiners": [_mini(e, date=e.join_date.isoformat()) for e in current.filter(join_date__gt=today).order_by("join_date")[:8]],
        "without_manager": [_mini(e) for e in no_manager.order_by("user__first_name")[:8]],
        "leaving": [_mini(e, date=e.exit_date.isoformat() if e.exit_date else None)
                    for e in current.filter(status=Employee.Status.NOTICE).order_by("exit_date")[:8]],
        "recently_left": [_mini(e, date=e.exit_date.isoformat() if e.exit_date else None)
                          for e in left.order_by("-exit_date")[:5]],
        "anniversaries": anniversaries[:8],
    }
