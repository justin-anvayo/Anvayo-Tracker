from django.contrib.auth import password_validation
from django.contrib.auth.tokens import default_token_generator
from django.utils.encoding import force_str
from django.utils.http import urlsafe_base64_decode
from rest_framework import serializers

from .models import Role, User


class MeSerializer(serializers.ModelSerializer):
    full_name = serializers.CharField(read_only=True)
    is_hr_or_admin = serializers.BooleanField(read_only=True)
    employee_id = serializers.SerializerMethodField()
    can_manage_projects = serializers.SerializerMethodField()
    permissions = serializers.SerializerMethodField()

    class Meta:
        model = User
        fields = ["id", "email", "first_name", "last_name", "full_name", "role", "is_hr_or_admin", "employee_id", "can_manage_projects", "permissions"]
        read_only_fields = ["email", "role"]

    def get_employee_id(self, obj):
        employee = getattr(obj, "employee", None)
        return employee.id if employee else None

    def get_can_manage_projects(self, obj):
        from apps.projects.permissions import can_manage_projects

        return can_manage_projects(obj)

    def get_permissions(self, obj):
        """What the UI should offer this user. The API enforces the same rules (apps/accounts/rbac.py)."""
        from apps.employees.access import report_user_ids
        from apps.projects.permissions import can_manage_projects, sees_all_projects
        from apps.projects.views import can_view_workload

        from .rbac import P, allowed_reports, has, permissions_of

        has_reports = bool(report_user_ids(obj))
        return {
            # Role permissions, by their rbac names
            **{perm: perm in permissions_of(obj) for perm in sorted(vars(P)[k] for k in vars(P) if k.isupper())},
            # Combined with the reporting line
            "approve_time": has(obj, P.APPROVE_ALL_TIME) or has_reports,
            "view_team_time": has(obj, P.VIEW_ALL_TIME) or has_reports,
            "approve_leave": has(obj, P.APPROVE_ALL_LEAVE) or has_reports,
            "has_reports": has_reports,
            "view_workload": can_view_workload(obj),
            "reports": allowed_reports(obj),
            # Older names still used by the UI
            "manage_people": has(obj, P.MANAGE_EMPLOYEES),
            "manage_projects": can_manage_projects(obj),
            "all_projects": sees_all_projects(obj),
            "edit_issues": has(obj, P.WORK_ON_ISSUES),
            "manage_leave": has(obj, P.MANAGE_LEAVE_SETTINGS),
        }


class SetPasswordSerializer(serializers.Serializer):
    uid = serializers.CharField()
    token = serializers.CharField()
    password = serializers.CharField(write_only=True)

    def validate(self, attrs):
        try:
            pk = force_str(urlsafe_base64_decode(attrs["uid"]))
            user = User.objects.get(pk=pk, is_active=True)
        except (ValueError, TypeError, User.DoesNotExist):
            raise serializers.ValidationError({"token": "This link is invalid."})
        if not default_token_generator.check_token(user, attrs["token"]):
            raise serializers.ValidationError({"token": "This link is invalid or has already been used."})
        password_validation.validate_password(attrs["password"], user)
        attrs["user"] = user
        return attrs

    def save(self, **kwargs):
        user = self.validated_data["user"]
        first_time = not user.has_usable_password()
        user.set_password(self.validated_data["password"])
        user.save(update_fields=["password"])
        employee = getattr(user, "employee", None)
        if first_time and employee is not None:
            from apps.employees.services import Kind, record

            record(employee, Kind.ACTIVATED, actor=user, new="Set a password and signed in")
            from apps.notifications.services import notify, people_admins

            told = {employee.manager.user if employee.manager_id else None, *people_admins().exclude(pk=user.pk)} - {None}
            for person in told:
                notify(person, "employee_joined", f"{user.full_name} has joined Anvayo Tracker",
                       message=f"{employee.designation}, {employee.department.name} · activated their account.",
                       link=f"/employees/{employee.id}", actor=user)
        return user
