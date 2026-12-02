from django.contrib import admin

from .models import TimeEntry, Timesheet


@admin.register(TimeEntry)
class TimeEntryAdmin(admin.ModelAdmin):
    list_display = ["user", "date", "minutes", "issue", "project", "billable"]
    list_filter = ["billable", "project"]


@admin.register(Timesheet)
class TimesheetAdmin(admin.ModelAdmin):
    list_display = ["user", "week_start", "status", "reviewer"]
    list_filter = ["status"]
