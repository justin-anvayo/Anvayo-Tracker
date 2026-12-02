from django.urls import path

from .overview import CompanyOverview
from .views import AvailableReports, ReportView

urlpatterns = [
    path("", AvailableReports.as_view(), name="reports"),
    path("overview/", CompanyOverview.as_view(), name="company-overview"),
    path("<slug:name>/", ReportView.as_view(), name="report"),
]
