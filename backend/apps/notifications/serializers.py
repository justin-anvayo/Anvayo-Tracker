from rest_framework import serializers

from .models import CATEGORIES, EVENTS, Notification, NotificationSettings, PushSubscription


class NotificationSerializer(serializers.ModelSerializer):
    actor_name = serializers.CharField(source="actor.full_name", read_only=True, default=None)
    actor_photo = serializers.SerializerMethodField()
    category_label = serializers.SerializerMethodField()
    important = serializers.BooleanField(read_only=True)

    class Meta:
        model = Notification
        fields = ["id", "verb", "category", "category_label", "important", "title", "message", "link", "is_read",
                  "actor_name", "actor_photo", "created_at"]
        read_only_fields = fields

    def get_category_label(self, n):
        return CATEGORIES.get(n.category, "Company")

    def get_actor_photo(self, n):
        emp = getattr(n.actor, "employee", None) if n.actor_id else None
        photo = getattr(emp, "photo", None)
        return photo.url if photo else None


class PreferenceSerializer(serializers.Serializer):
    event = serializers.ChoiceField(choices=list(EVENTS))
    label = serializers.CharField(read_only=True)
    category = serializers.CharField(read_only=True)
    important = serializers.BooleanField(read_only=True)
    in_app = serializers.BooleanField()
    push = serializers.BooleanField(required=False)
    email = serializers.BooleanField()


class SettingsSerializer(serializers.ModelSerializer):
    class Meta:
        model = NotificationSettings
        fields = ["in_app", "push", "email", "sound"]


class DeviceSerializer(serializers.ModelSerializer):
    label = serializers.CharField(source="device_label", read_only=True)
    is_this_device = serializers.SerializerMethodField()

    class Meta:
        model = PushSubscription
        fields = ["id", "label", "created_at", "last_success_at", "last_error", "is_this_device"]

    def get_is_this_device(self, sub):
        return sub.endpoint == self.context.get("endpoint")


class SubscribeSerializer(serializers.Serializer):
    endpoint = serializers.URLField(max_length=1000)
    p256dh = serializers.CharField(max_length=200)
    auth = serializers.CharField(max_length=100)
    user_agent = serializers.CharField(max_length=300, required=False, allow_blank=True)


class AnnouncementSerializer(serializers.Serializer):
    title = serializers.CharField(max_length=255)
    message = serializers.CharField(required=False, allow_blank=True)
    department = serializers.IntegerField(required=False, allow_null=True, help_text="Leave empty for everyone")
    important = serializers.BooleanField(required=False, default=False,
                                         help_text="Administrative update: always shown in the app, pushed and emailed by default")
