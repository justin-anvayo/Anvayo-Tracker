import re

from django.conf import settings
from django.db import IntegrityError, models, transaction

CODE_PREFIX = "EMP"


def next_emp_code() -> str:
    """EMP001, EMP002, ... one past the highest number in use (gaps from deletions are not reused)."""
    numbers = [
        int(m.group(1)) for code in Employee.objects.filter(emp_code__startswith=CODE_PREFIX).values_list("emp_code", flat=True)
        if (m := re.fullmatch(rf"{CODE_PREFIX}(\d+)", code))
    ]
    return f"{CODE_PREFIX}{max(numbers, default=0) + 1:03}"


class Department(models.Model):
    name = models.CharField(max_length=100, unique=True)
    head = models.ForeignKey(
        "Employee", null=True, blank=True, on_delete=models.SET_NULL, related_name="headed_departments"
    )
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["name"]

    def __str__(self):
        return self.name


class Employee(models.Model):
    """
    An employee record. Never deleted: leaving sets status to RESIGNED and disables the login,
    so history, time and leave stay intact.

    Lifecycle: registered (invite sent) -> activated (password set) -> ACTIVE
    -> resignation recorded (NOTICE, with a last working day) -> offboarded (RESIGNED, login off).
    """

    class Status(models.TextChoices):
        ACTIVE = "active", "Active"
        ON_LEAVE = "on_leave", "On long leave"
        NOTICE = "notice", "Serving notice"
        RESIGNED = "resigned", "Left"

    class EmploymentType(models.TextChoices):
        FULL_TIME = "full_time", "Full-time"
        PART_TIME = "part_time", "Part-time"
        CONTRACT = "contract", "Contract"
        INTERN = "intern", "Intern"

    user = models.OneToOneField(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="employee")
    emp_code = models.CharField("Employee ID", max_length=20, unique=True, help_text="Assigned automatically.")
    phone = models.CharField("Mobile number", max_length=20, blank=True)
    department = models.ForeignKey(Department, on_delete=models.PROTECT, related_name="employees")
    designation = models.CharField(max_length=100)
    manager = models.ForeignKey("self", null=True, blank=True, on_delete=models.SET_NULL, related_name="reports")
    employment_type = models.CharField(max_length=20, choices=EmploymentType.choices, default=EmploymentType.FULL_TIME)
    join_date = models.DateField()
    resignation_date = models.DateField(null=True, blank=True, help_text="When the resignation was handed in.")
    exit_date = models.DateField(null=True, blank=True, help_text="Last working day, once someone resigns or is let go.")
    exit_reason = models.CharField(max_length=255, blank=True)
    status = models.CharField(max_length=20, choices=Status.choices, default=Status.ACTIVE)
    photo = models.ImageField(upload_to="employees/", blank=True)

    skills = models.CharField(max_length=500, blank=True, help_text="Comma-separated, e.g. React, Django, Testing")
    experience_years = models.DecimalField(
        max_digits=4, decimal_places=1, default=0, help_text="Work experience before joining, in years."
    )

    # Seen only by HR, admins and the employee.
    emergency_contact_name = models.CharField(max_length=120, blank=True)
    emergency_contact_relation = models.CharField(max_length=60, blank=True)
    emergency_contact_phone = models.CharField(max_length=20, blank=True)

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ["emp_code"]

    def save(self, *args, **kwargs):
        if self.emp_code:
            return super().save(*args, **kwargs)
        # Two registrations at once can pick the same number; the unique index catches it, so retry.
        for _ in range(5):
            self.emp_code = next_emp_code()
            try:
                with transaction.atomic():
                    return super().save(*args, **kwargs)
            except IntegrityError:
                if Employee.objects.filter(emp_code=self.emp_code).exists():
                    continue
                raise
        raise IntegrityError("Could not assign an employee ID.")

    @property
    def skill_list(self) -> list[str]:
        return [s.strip() for s in self.skills.split(",") if s.strip()]

    def __str__(self):
        return f"{self.emp_code} · {self.user.full_name}"


class EmployeeHistory(models.Model):
    """One change in someone's employment, kept forever (joining, transfers, promotions, exits)."""

    class Kind(models.TextChoices):
        JOINED = "joined", "Joined"
        ACTIVATED = "activated", "Activated account"
        DESIGNATION = "designation", "Designation"
        DEPARTMENT = "department", "Department"
        MANAGER = "manager", "Reporting manager"
        ROLE = "role", "Access role"
        STATUS = "status", "Employment status"
        EMPLOYMENT_TYPE = "employment_type", "Employment type"
        JOIN_DATE = "join_date", "Joining date"
        RESIGNATION = "resignation", "Resignation"
        RESIGNATION_WITHDRAWN = "resignation_withdrawn", "Resignation withdrawn"
        EXIT = "exit", "Left the company"

    employee = models.ForeignKey(Employee, on_delete=models.CASCADE, related_name="history")
    kind = models.CharField(max_length=30, choices=Kind.choices)
    old_value = models.CharField(max_length=255, blank=True)
    new_value = models.CharField(max_length=255, blank=True)
    effective_date = models.DateField()
    note = models.CharField(max_length=255, blank=True)
    changed_by = models.ForeignKey(settings.AUTH_USER_MODEL, null=True, blank=True, on_delete=models.SET_NULL, related_name="+")
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ["-effective_date", "-id"]
        indexes = [models.Index(fields=["employee", "-effective_date"])]

    def __str__(self):
        return f"{self.employee} {self.kind} {self.old_value} -> {self.new_value}"
