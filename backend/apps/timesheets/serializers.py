from datetime import timedelta

from django.db.models import Sum
from django.utils import timezone
from rest_framework import serializers

from apps.projects.models import Project
from apps.projects.permissions import visible_projects
from apps.projects.serializers import UserMiniSerializer

from .models import TimeEntry, Timesheet, TimesheetEvent, is_locked


class TimeEntrySerializer(serializers.ModelSerializer):
    issue_key = serializers.CharField(source="issue.key", read_only=True, default=None)
    issue_title = serializers.CharField(source="issue.title", read_only=True, default=None)
    project_name = serializers.CharField(source="project.name", read_only=True, default=None)
    project_color = serializers.CharField(source="project.color", read_only=True, default=None)
    user_detail = UserMiniSerializer(source="user", read_only=True)
    project = serializers.PrimaryKeyRelatedField(queryset=Project.objects.all(), required=False, allow_null=True)

    class Meta:
        model = TimeEntry
        fields = [
            "id", "user_detail", "issue", "issue_key", "issue_title", "project", "project_name", "project_color",
            "date", "minutes", "description", "billable", "created_at",
        ]
        read_only_fields = ["created_at"]

    def validate_minutes(self, v):
        if not 1 <= v <= 24 * 60:
            raise serializers.ValidationError("Enter between 1 minute and 24 hours.")
        return v

    def validate_date(self, d):
        if d > timezone.localdate():
            raise serializers.ValidationError("You can't log time in the future.")
        return d

    def validate(self, attrs):
        user = self.context["request"].user
        issue = attrs.get("issue", getattr(self.instance, "issue", None))
        project = attrs.get("project", getattr(self.instance, "project", None))
        visible = visible_projects(user)
        if issue and not visible.filter(pk=issue.project_id).exists():
            raise serializers.ValidationError({"issue": "You are not a member of this issue's project."})
        if issue:
            attrs["project"] = issue.project
        elif project and not visible.filter(pk=project.pk).exists():
            raise serializers.ValidationError({"project": "You are not a member of this project."})
        if not issue and not attrs.get("description", getattr(self.instance, "description", "")):
            raise serializers.ValidationError({"description": "Describe the work when it isn't logged against an issue."})

        date = attrs.get("date", getattr(self.instance, "date", None))
        if is_locked(user, date) or (self.instance and is_locked(user, self.instance.date)):
            raise serializers.ValidationError({"date": "That week is submitted or approved and can't be changed."})
        minutes = attrs.get("minutes", getattr(self.instance, "minutes", 0))
        others = TimeEntry.objects.filter(user=user, date=date)
        if self.instance:
            others = others.exclude(pk=self.instance.pk)
        if (others.aggregate(m=Sum("minutes"))["m"] or 0) + minutes > 24 * 60:
            raise serializers.ValidationError({"minutes": "That would be more than 24 hours on one day."})
        return attrs


class TimesheetSerializer(serializers.ModelSerializer):
    user_detail = UserMiniSerializer(source="user", read_only=True)
    reviewer_detail = UserMiniSerializer(source="reviewer", read_only=True)
    total_minutes = serializers.SerializerMethodField()

    class Meta:
        model = Timesheet
        fields = ["id", "user_detail", "week_start", "status", "submitted_at", "reviewer_detail", "reviewed_at", "note", "total_minutes"]

    def get_total_minutes(self, obj):
        end = obj.week_start + timedelta(days=6)
        return TimeEntry.objects.filter(user=obj.user_id, date__range=(obj.week_start, end)).aggregate(m=Sum("minutes"))["m"] or 0


class TimesheetEventSerializer(serializers.ModelSerializer):
    actor_detail = UserMiniSerializer(source="actor", read_only=True)
    action_display = serializers.CharField(source="get_action_display", read_only=True)

    class Meta:
        model = TimesheetEvent
        fields = ["id", "action", "action_display", "actor_detail", "text", "changes", "created_at"]


class CorrectionSerializer(serializers.Serializer):
    """An administrator's correction to a locked week. Every change is kept in the timesheet history."""

    reason = serializers.CharField(max_length=1000)
    changes = serializers.ListField(child=serializers.DictField(), min_length=1, max_length=50)

    def validate_reason(self, v):
        if len(v.strip()) < 5:
            raise serializers.ValidationError("Explain the correction (at least a few words).")
        return v.strip()
