from django.conf import settings
from django.conf.urls.static import static
from django.contrib import admin
from django.urls import include, path
from django.views.generic import RedirectView
from drf_spectacular.views import SpectacularAPIView, SpectacularSwaggerView

admin.site.site_header = "Anvayo Tracker Admin"
admin.site.site_title = "Anvayo Tracker"

urlpatterns = [
    # The UI is the React app; send people who open the API host there.
    path("", RedirectView.as_view(url=settings.FRONTEND_URL, permanent=False)),
    path("admin/", admin.site.urls),
    path("api/auth/", include("apps.accounts.urls")),
    path("api/", include("apps.employees.urls")),
    path("api/", include("apps.projects.urls")),
    path("api/notifications/", include("apps.notifications.urls")),
    path("api/leave/", include("apps.leave.urls")),
    path("api/time/", include("apps.timesheets.urls")),
    path("api/reports/", include("apps.reports.urls")),
    path("api/calendar/", include("apps.calendars.urls")),
    path("api/schema/", SpectacularAPIView.as_view(), name="schema"),
    path("api/docs/", SpectacularSwaggerView.as_view(url_name="schema"), name="docs"),
]

if settings.DEBUG:
    urlpatterns += static(settings.MEDIA_URL, document_root=settings.MEDIA_ROOT)
