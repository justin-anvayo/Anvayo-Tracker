from django.urls import path
from .views import LoginView, MeView, RefreshView, LogoutView, SetPasswordView

urlpatterns = [
    path("login/", LoginView.as_view(), name="login"),
    path("refresh/", RefreshView.as_view(), name="token-refresh"),
    path("logout/", LogoutView.as_view(), name="logout"),
    path("me/", MeView.as_view(), name="me"),
    path("set-password/", SetPasswordView.as_view(), name="set-password"),
]
