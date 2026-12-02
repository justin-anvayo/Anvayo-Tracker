from django.contrib import admin

from .models import Department, Employee


@admin.register(Department)
class DepartmentAdmin(admin.ModelAdmin):
    list_display = ["name", "head"]
    search_fields = ["name"]


@admin.register(Employee)
class EmployeeAdmin(admin.ModelAdmin):
    list_display = ["emp_code", "user", "department", "designation", "manager", "status", "join_date"]
    list_filter = ["department", "status"]
    search_fields = ["emp_code", "user__first_name", "user__last_name", "user__email"]
    autocomplete_fields = ["user", "manager"]
    list_select_related = ["user", "department", "manager__user"]
