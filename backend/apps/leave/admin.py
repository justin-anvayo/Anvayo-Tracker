from django.contrib import admin

from .models import Holiday, LeaveRequest, LeaveType


@admin.register(LeaveType)
class LeaveTypeAdmin(admin.ModelAdmin):
    list_display = ["name", "code", "annual_quota", "is_paid", "is_active"]


@admin.register(Holiday)
class HolidayAdmin(admin.ModelAdmin):
    list_display = ["date", "name"]


@admin.register(LeaveRequest)
class LeaveRequestAdmin(admin.ModelAdmin):
    list_display = ["user", "leave_type", "start_date", "end_date", "days", "status", "approver"]
    list_filter = ["status", "leave_type"]
    search_fields = ["user__first_name", "user__last_name", "user__email"]
