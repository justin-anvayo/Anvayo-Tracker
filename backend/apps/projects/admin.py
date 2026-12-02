from django.contrib import admin

from .models import Activity, Comment, Issue, Project


@admin.register(Project)
class ProjectAdmin(admin.ModelAdmin):
    list_display = ["key", "name", "lead", "is_archived"]
    search_fields = ["key", "name"]
    filter_horizontal = ["members"]


class CommentInline(admin.TabularInline):
    model = Comment
    extra = 0


@admin.register(Issue)
class IssueAdmin(admin.ModelAdmin):
    list_display = ["__str__", "type", "status", "priority", "assignee", "due_date"]
    list_filter = ["project", "status", "type", "priority"]
    search_fields = ["title", "description"]
    inlines = [CommentInline]
    list_select_related = ["project", "assignee"]


admin.site.register(Activity)
