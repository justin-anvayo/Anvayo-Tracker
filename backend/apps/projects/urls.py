from django.urls import path
from rest_framework.routers import DefaultRouter

from .bug_views import BugDashboardView, BugReportView, BugViewSet
from .views import (
    AttachmentFileView, AttachmentViewSet, ChecklistItemViewSet, CommentViewSet, DashboardView, IssueViewSet, ModuleViewSet,
    PeopleView, ProjectViewSet, WorkloadView, WorkspaceView,
)

router = DefaultRouter()
router.register("projects", ProjectViewSet, basename="project")
router.register("modules", ModuleViewSet, basename="module")
router.register("issues", IssueViewSet, basename="issue")
router.register("bugs", BugViewSet, basename="bug")
router.register("comments", CommentViewSet, basename="comment")
router.register("checklist", ChecklistItemViewSet, basename="checklist")
router.register("attachments", AttachmentViewSet, basename="attachment")

urlpatterns = [
    path("dashboard/", DashboardView.as_view(), name="dashboard"),
    path("people/", PeopleView.as_view(), name="people"),
    path("workload/", WorkloadView.as_view(), name="workload"),
    path("workspace/", WorkspaceView.as_view(), name="workspace"),
    path("bugs/dashboard/", BugDashboardView.as_view(), name="bug-dashboard"),
    path("bugs/report/", BugReportView.as_view(), name="bug-report"),
    path("files/<str:token>/", AttachmentFileView.as_view(), name="attachment-file"),
] + router.urls
