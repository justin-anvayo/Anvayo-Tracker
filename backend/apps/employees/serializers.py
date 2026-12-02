from django.db import transaction
from django.utils import timezone
from rest_framework import serializers

from apps.accounts.models import Role, User
from apps.accounts.rbac import P, has

from . import access
from .models import Department, Employee, EmployeeHistory

PRIVATE_EMERGENCY = ("emergency_contact_name", "emergency_contact_relation", "emergency_contact_phone")

# What a complete profile has; employees fill these in themselves after activating.
PROFILE_CHECKLIST = [
    ("photo", "Profile photo"),
    ("phone", "Mobile number"),
    ("skills", "Skills"),
    ("emergency_contact_name", "Emergency contact name"),
    ("emergency_contact_phone", "Emergency contact phone"),
]


def profile_completion(employee) -> dict:
    missing = [label for field, label in PROFILE_CHECKLIST if not getattr(employee, field)]
    done = len(PROFILE_CHECKLIST) - len(missing)
    return {"percent": round(done * 100 / len(PROFILE_CHECKLIST)), "missing": missing}


def tenure_years(employee, today=None) -> float:
    today = today or timezone.localdate()
    end = employee.exit_date if employee.status == Employee.Status.RESIGNED and employee.exit_date else today
    return max(0.0, round((end - employee.join_date).days / 365.25, 1))


class DepartmentSerializer(serializers.ModelSerializer):
    head_name = serializers.CharField(source="head.user.full_name", read_only=True, default=None)
    employee_count = serializers.IntegerField(read_only=True)

    class Meta:
        model = Department
        fields = ["id", "name", "head", "head_name", "employee_count"]


class EmployeeSerializer(serializers.ModelSerializer):
    """
    The full employee record. Private parts are blanked per viewer (see employees/access.py):
    mobile number for HR, admins, self and manager; emergency contact for HR, admins and self.
    Resignation and offboarding go through their own endpoints so they are always recorded properly.
    """

    # Fields stored on the linked User account
    first_name = serializers.CharField(source="user.first_name", max_length=150)
    last_name = serializers.CharField(source="user.last_name", max_length=150)
    email = serializers.EmailField(source="user.email")
    role = serializers.ChoiceField(source="user.role", choices=Role.choices, default=Role.DEVELOPER)
    user_id = serializers.IntegerField(source="user.id", read_only=True)

    full_name = serializers.CharField(source="user.full_name", read_only=True)
    department_name = serializers.CharField(source="department.name", read_only=True)
    manager_name = serializers.CharField(source="manager.user.full_name", read_only=True, default=None)
    status_display = serializers.CharField(source="get_status_display", read_only=True)
    employment_type_display = serializers.CharField(source="get_employment_type_display", read_only=True)
    account_status = serializers.SerializerMethodField(help_text="invited | active | disabled")
    tenure_years = serializers.SerializerMethodField()
    total_experience_years = serializers.SerializerMethodField()
    projects = serializers.SerializerMethodField()
    reports_count = serializers.IntegerField(read_only=True, default=0)
    profile_completion = serializers.SerializerMethodField()
    can = serializers.SerializerMethodField(help_text="What the current user may see and do on this record")
    effective_date = serializers.DateField(
        write_only=True, required=False,
        help_text="When a transfer, promotion or other change takes effect (default today). Goes into the history.",
    )

    class Meta:
        model = Employee
        fields = [
            "id", "user_id", "emp_code", "first_name", "last_name", "full_name", "email", "role",
            "phone", "department", "department_name", "designation", "manager", "manager_name",
            "employment_type", "employment_type_display", "join_date", "resignation_date", "exit_date", "exit_reason",
            "status", "status_display", "account_status", "photo", "skills", "experience_years",
            "tenure_years", "total_experience_years", *PRIVATE_EMERGENCY,
            "projects", "reports_count", "profile_completion", "can", "effective_date", "created_at",
        ]
        read_only_fields = ["emp_code", "resignation_date", "exit_reason", "created_at"]

    # --- reading -------------------------------------------------------------------------------

    def _viewer(self):
        request = self.context.get("request")
        return request.user if request else None

    def to_representation(self, instance):
        data = super().to_representation(instance)
        viewer = self._viewer()
        if viewer is None:
            return data
        if not access.sees_contact(viewer, instance):
            data["phone"] = ""
        if not access.sees_emergency_contact(viewer, instance):
            for f in PRIVATE_EMERGENCY:
                data[f] = None
        if not (has(viewer, P.MANAGE_EMPLOYEES) or instance.user_id == viewer.pk):
            data["profile_completion"] = None
            data["exit_reason"] = ""
        return data

    def get_account_status(self, obj):
        if not obj.user.is_active:
            return "disabled"
        return "active" if obj.user.has_usable_password() else "invited"

    def get_tenure_years(self, obj):
        return tenure_years(obj)

    def get_total_experience_years(self, obj):
        return round(float(obj.experience_years) + tenure_years(obj), 1)

    def get_projects(self, obj):
        # Prefetched as user__projects in the view; archived ones are left out.
        return [{"id": p.id, "key": p.key, "name": p.name, "color": p.color}
                for p in obj.user.projects.all() if not p.is_archived]

    def get_profile_completion(self, obj):
        return profile_completion(obj)

    def get_can(self, obj):
        viewer = self._viewer()
        if viewer is None:
            return None
        manage = has(viewer, P.MANAGE_EMPLOYEES) and (obj.user.role != Role.SUPER_ADMIN or has(viewer, P.GRANT_SUPER_ADMIN))
        return {
            "edit": manage,
            "edit_own_profile": obj.user_id == viewer.pk,
            "view_history": access.sees_history(viewer, obj),
            "view_emergency_contact": access.sees_emergency_contact(viewer, obj),
            "lifecycle": manage and obj.user_id != viewer.pk,  # resign / offboard: never yourself
        }

    # --- writing -------------------------------------------------------------------------------

    def validate_email(self, value):
        value = value.lower()
        qs = User.objects.filter(email__iexact=value)
        if self.instance:
            qs = qs.exclude(pk=self.instance.user_id)
        if qs.exists():
            raise serializers.ValidationError("An account with this email already exists.")
        return value

    def validate_role(self, value):
        user = self._viewer()
        if value == Role.SUPER_ADMIN and not has(user, P.GRANT_SUPER_ADMIN):
            raise serializers.ValidationError("Only a super admin can grant the Super Admin role.")
        if self.instance and value != self.instance.user.role:
            if self.instance.user_id == getattr(user, "pk", None) and not has(user, P.GRANT_SUPER_ADMIN):
                raise serializers.ValidationError("You can't change your own role.")
            if self.instance.user.role == Role.SUPER_ADMIN and not has(user, P.GRANT_SUPER_ADMIN):
                raise serializers.ValidationError("Only a super admin can change a super admin's role.")
        return value

    def validate_status(self, value):
        current = self.instance.status if self.instance else Employee.Status.ACTIVE
        if value != current and Employee.Status.RESIGNED in (value, current):
            raise serializers.ValidationError("Use Offboard to end someone's employment.")
        if value != current and Employee.Status.NOTICE in (value, current):
            raise serializers.ValidationError("Use Record resignation (or Withdraw resignation) to change this.")
        return value

    def validate_experience_years(self, value):
        if not 0 <= value <= 60:
            raise serializers.ValidationError("Enter years of experience between 0 and 60.")
        return value

    def validate(self, attrs):
        user = self._viewer()
        if self.instance and self.instance.user.role == Role.SUPER_ADMIN and not has(user, P.GRANT_SUPER_ADMIN):
            raise serializers.ValidationError("Only a super admin can edit a super admin's record.")
        manager = attrs.get("manager")
        if manager and manager.status == Employee.Status.RESIGNED:
            raise serializers.ValidationError({"manager": f"{manager.user.full_name} has left the company."})
        if manager and self.instance:
            if manager.pk == self.instance.pk:
                raise serializers.ValidationError({"manager": "An employee cannot be their own manager."})
            # Walk up from the new manager; reaching this employee would make a loop.
            seen, m = set(), manager
            while m and m.pk not in seen:
                if m.pk == self.instance.pk:
                    raise serializers.ValidationError(
                        {"manager": f"{manager.user.full_name} already reports to {self.instance.user.full_name}, so this would make a loop."}
                    )
                seen.add(m.pk)
                m = m.manager
        join = attrs.get("join_date", getattr(self.instance, "join_date", None))
        exit_ = attrs.get("exit_date", getattr(self.instance, "exit_date", None))
        if join and exit_ and exit_ < join:
            raise serializers.ValidationError({"exit_date": "The exit date can't be before the joining date."})
        if attrs.get("exit_date") and self.instance and self.instance.status == Employee.Status.ACTIVE:
            raise serializers.ValidationError({"exit_date": "Record a resignation first; the exit date is set there."})
        return attrs

    @transaction.atomic
    def create(self, validated_data):
        validated_data.pop("effective_date", None)
        user_data = validated_data.pop("user")
        user = User.objects.create_user(
            email=user_data["email"],
            first_name=user_data["first_name"],
            last_name=user_data["last_name"],
            role=user_data.get("role", Role.DEVELOPER),
        )
        return Employee.objects.create(user=user, **validated_data)

    @transaction.atomic
    def update(self, instance, validated_data):
        validated_data.pop("effective_date", None)  # used by the view for history
        user_data = validated_data.pop("user", {})
        user = instance.user
        if user_data:
            for field, value in user_data.items():
                setattr(user, field, value)
            user.save()
        return super().update(instance, validated_data)


class OwnProfileSerializer(serializers.ModelSerializer):
    """What employees can change about themselves. Job details stay with HR."""

    class Meta:
        model = Employee
        fields = ["phone", "photo", "skills", "experience_years", *PRIVATE_EMERGENCY]

    def validate_experience_years(self, value):
        if not 0 <= value <= 60:
            raise serializers.ValidationError("Enter years of experience between 0 and 60.")
        return value

    def validate_skills(self, value):
        # Tidy "react,  Django ,," into "react, Django"
        return ", ".join(s.strip() for s in value.split(",") if s.strip())


class EmployeeHistorySerializer(serializers.ModelSerializer):
    kind_display = serializers.CharField(source="get_kind_display", read_only=True)
    changed_by_name = serializers.CharField(source="changed_by.full_name", read_only=True, default=None)

    class Meta:
        model = EmployeeHistory
        fields = ["id", "kind", "kind_display", "old_value", "new_value", "effective_date", "note", "changed_by_name", "created_at"]


class ResignationSerializer(serializers.Serializer):
    resignation_date = serializers.DateField(required=False)
    exit_date = serializers.DateField(help_text="Last working day")
    reason = serializers.CharField(max_length=255, required=False, allow_blank=True)

    def validate(self, attrs):
        attrs.setdefault("resignation_date", timezone.localdate())
        if attrs["exit_date"] < attrs["resignation_date"]:
            raise serializers.ValidationError({"exit_date": "The last working day can't be before the resignation date."})
        employee = self.context["employee"]
        if attrs["exit_date"] < employee.join_date:
            raise serializers.ValidationError({"exit_date": "The last working day can't be before they joined."})
        return attrs


class OffboardSerializer(serializers.Serializer):
    exit_date = serializers.DateField(required=False)
    new_manager = serializers.PrimaryKeyRelatedField(
        queryset=Employee.objects.exclude(status=Employee.Status.RESIGNED), required=False, allow_null=True,
        help_text="Who their direct reports move to. Default: the leaver's own manager.",
    )
    unassign_issues = serializers.BooleanField(default=True)
    reason = serializers.CharField(max_length=255, required=False, allow_blank=True)

    def validate(self, attrs):
        employee = self.context["employee"]
        if attrs.get("new_manager") and attrs["new_manager"].pk == employee.pk:
            raise serializers.ValidationError({"new_manager": "Pick someone who is staying."})
        exit_date = attrs.get("exit_date")
        if exit_date and exit_date < employee.join_date:
            raise serializers.ValidationError({"exit_date": "The exit date can't be before they joined."})
        return attrs

