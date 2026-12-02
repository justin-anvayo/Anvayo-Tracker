from django.contrib import admin

from .models import Notification, NotificationPreference


@admin.register(Notification)
class NotificationAdmin(admin.ModelAdmin):
    list_display = ["recipient", "verb", "title", "is_read", "created_at"]
    list_filter = ["verb", "is_read"]
    search_fields = ["title", "recipient__email"]


admin.site.register(NotificationPreference)
