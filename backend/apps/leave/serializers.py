from django.core import signing
from django.urls import reverse
from django.utils import timezone
from rest_framework import serializers

from apps.accounts.rbac import P, has
from apps.employees.access import can_approve_leave
from apps.projects.serializers import UserMiniSerializer

from .models import Holiday, LeaveDocument, LeavePolicy, LeaveRequest, LeaveType
from .services import evaluate, is_exceptional, routed_to


class LeaveTypeSerializer(serializers.ModelSerializer):
    class Meta:
        model = LeaveType
        fields = ["id", "name", "code", "color", "annual_quota", "is_paid", "is_active", "order",
                  "carry_forward_max", "allow_half_day", "counts_non_working_days", "reason_required",
                  "document_required_over", "min_notice_days", "max_consecutive_days"]

    def validate(self, attrs):
        quota = attrs.get("annual_quota", getattr(self.instance, "annual_quota", 0))
        cf = attrs.get("carry_forward_max", getattr(self.instance, "carry_forward_max", 0))
        if quota == 0 and cf:
            raise serializers.ValidationError({"carry_forward_max": "Unlimited leave has nothing to carry forward."})
        return attrs


class LeavePolicySerializer(serializers.ModelSerializer):
    updated_by_detail = UserMiniSerializer(source="updated_by", read_only=True)

    class Meta:
        model = LeavePolicy
        fields = ["weekend_days", "half_day_enabled", "backdate_days", "escalate_after_days", "updated_at", "updated_by_detail"]

    def validate_weekend_days(self, v):
        if not isinstance(v, list) or any(not isinstance(d, int) or not 0 <= d <= 6 for d in v):
            raise serializers.ValidationError("Use weekday numbers 0 (Monday) to 6 (Sunday).")
        if len(set(v)) > 3:
            raise serializers.ValidationError("At least four working days a week, please.")
        return sorted(set(v))


class HolidaySerializer(serializers.ModelSerializer):
    class Meta:
        model = Holiday
        fields = ["id", "date", "name"]


def document_token(doc, user) -> str:
    return signing.dumps({"d": doc.pk, "u": user.pk}, salt="leave-document")


class LeaveDocumentSerializer(serializers.ModelSerializer):
    url = serializers.SerializerMethodField()

    class Meta:
        model = LeaveDocument
        fields = ["id", "name", "size", "content_type", "created_at", "url"]

    def get_url(self, obj):
        request = self.context.get("request")
        return reverse("leave-document-file", args=[document_token(obj, request.user)]) if request else None


class LeaveRequestSerializer(serializers.ModelSerializer):
    user_detail = UserMiniSerializer(source="user", read_only=True)
    approver_detail = UserMiniSerializer(source="approver", read_only=True)
    cancelled_by_detail = UserMiniSerializer(source="cancelled_by", read_only=True)
    leave_type_detail = LeaveTypeSerializer(source="leave_type", read_only=True)
    department = serializers.CharField(source="user.employee.department.name", read_only=True, default=None)
    documents = LeaveDocumentSerializer(many=True, read_only=True)
    waiting_on = serializers.SerializerMethodField(help_text="Who can act on it now (names), for pending requests")
    can_approve = serializers.SerializerMethodField()
    can_reject = serializers.SerializerMethodField()
    needs_note = serializers.SerializerMethodField(help_text="Deciding it is an exceptional approval: a note is required")
    can_cancel = serializers.SerializerMethodField()
    can_add_documents = serializers.SerializerMethodField()

    class Meta:
        model = LeaveRequest
        fields = [
            "id", "user_detail", "department", "leave_type", "leave_type_detail", "start_date", "end_date", "half_day",
            "half_day_part", "days", "reason", "status", "approver_detail", "decided_at", "decision_note", "exceptions",
            "override", "cancelled_by_detail", "cancelled_at", "documents", "created_at", "waiting_on",
            "can_approve", "can_reject", "needs_note", "can_cancel", "can_add_documents",
        ]
        read_only_fields = ["days", "status", "decided_at", "decision_note", "exceptions", "override", "cancelled_at", "created_at"]

    def _me(self):
        return self.context["request"].user

    def get_waiting_on(self, obj):
        if obj.status != "pending":
            return []
        people = routed_to(obj)
        return [p.full_name for p in people[:3]] + ([f"+{len(people) - 3} more"] if len(people) > 3 else [])

    def get_can_reject(self, obj):
        return obj.status == "pending" and can_approve_leave(self._me(), obj.user)

    def get_can_approve(self, obj):
        # Policy exceptions are approved only by HR or a Super Admin.
        return self.get_can_reject(obj) and (not obj.exceptions or has(self._me(), P.APPROVE_ALL_LEAVE))

    def get_needs_note(self, obj):
        me = self._me()
        return obj.status == "pending" and has(me, P.APPROVE_ALL_LEAVE) and me.pk != obj.user_id and is_exceptional(me, obj)

    def get_can_cancel(self, obj):
        me = self._me()
        if obj.user_id != me.pk and not can_approve_leave(me, obj.user):
            return False
        return obj.status == "pending" or (obj.status == "approved" and obj.start_date > timezone.localdate())

    def get_can_add_documents(self, obj):
        return obj.user_id == self._me().pk and obj.status in ("pending", "approved")

    def validate(self, attrs):
        request = self.context["request"]
        files = request.FILES.getlist("documents") if hasattr(request, "FILES") else []
        attrs.setdefault("half_day", False)
        if not attrs["half_day"]:
            attrs["half_day_part"] = ""
        ev = evaluate(self._me(), attrs["leave_type"], attrs["start_date"], attrs["end_date"], attrs["half_day"],
                      attrs.get("half_day_part", ""), attrs.get("reason", ""), documents=len(files))
        if ev.errors:
            raise serializers.ValidationError(ev.errors)
        attrs["days"], attrs["exceptions"] = ev.days, ev.exceptions
        return attrs


class LeavePreviewSerializer(serializers.Serializer):
    leave_type = serializers.PrimaryKeyRelatedField(queryset=LeaveType.objects.all())
    start_date = serializers.DateField()
    end_date = serializers.DateField()
    half_day = serializers.BooleanField(required=False, default=False)
    half_day_part = serializers.ChoiceField(choices=["", "first", "second"], required=False, default="")
    reason = serializers.CharField(required=False, allow_blank=True, default="")
    documents = serializers.IntegerField(required=False, default=0, min_value=0)


class WhoIsOffSerializer(serializers.ModelSerializer):
    """Public view: who is away and when. No reason or decision details."""

    user_detail = UserMiniSerializer(source="user", read_only=True)
    leave_type_name = serializers.CharField(source="leave_type.name")
    color = serializers.CharField(source="leave_type.color")

    class Meta:
        model = LeaveRequest
        fields = ["id", "user_detail", "leave_type_name", "color", "start_date", "end_date", "half_day", "half_day_part", "days"]


class DecisionSerializer(serializers.Serializer):
    note = serializers.CharField(max_length=255, required=False, allow_blank=True)
