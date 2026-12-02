import hashlib

from rest_framework import generics, status
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.permissions import AllowAny
from rest_framework.response import Response
from rest_framework.throttling import ScopedRateThrottle, SimpleRateThrottle
from rest_framework.views import APIView
from rest_framework_simplejwt.exceptions import TokenError
from rest_framework_simplejwt.serializers import TokenRefreshSerializer
from rest_framework_simplejwt.token_blacklist.models import BlacklistedToken, OutstandingToken
from rest_framework_simplejwt.settings import api_settings
from rest_framework_simplejwt.tokens import RefreshToken
from rest_framework_simplejwt.views import TokenObtainPairView, TokenRefreshView

from .serializers import MeSerializer, SetPasswordSerializer


class LoginAccountThrottle(SimpleRateThrottle):
    """Limits sign-in attempts per account, wherever they come from (password guessing)."""

    scope = "login_account"

    def get_cache_key(self, request, view):
        email = str(request.data.get("email", "")).strip().lower()
        if not email:
            return None
        return self.cache_format % {"scope": self.scope, "ident": hashlib.sha256(email.encode()).hexdigest()}


class LoginIPThrottle(SimpleRateThrottle):
    """Limits sign-in attempts per address (trying many accounts from one place)."""

    scope = "login_ip"

    def get_cache_key(self, request, view):
        return self.cache_format % {"scope": self.scope, "ident": self.get_ident(request)}


class LoginView(TokenObtainPairView):
    throttle_classes = [LoginAccountThrottle, LoginIPThrottle]


class ActiveUserRefreshSerializer(TokenRefreshSerializer):
    """simplejwt 5.3 refreshes tokens without checking the account: refuse deactivated (offboarded) people."""

    def validate(self, attrs):
        from .models import User

        user_id = RefreshToken(attrs["refresh"]).payload.get(api_settings.USER_ID_CLAIM)
        if not User.objects.filter(**{api_settings.USER_ID_FIELD: user_id, "is_active": True}).exists():
            raise AuthenticationFailed("This account is no longer active.", code="user_inactive")
        return super().validate(attrs)


class RefreshView(TokenRefreshView):
    serializer_class = ActiveUserRefreshSerializer


class MeView(generics.RetrieveUpdateAPIView):
    serializer_class = MeSerializer

    def get_object(self):
        return self.request.user


class SetPasswordView(APIView):
    """Used by the invite link and by 'forgot password'."""

    permission_classes = [AllowAny]
    throttle_classes = [ScopedRateThrottle]
    throttle_scope = "set_password"

    def post(self, request):
        serializer = SetPasswordSerializer(data=request.data)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        revoke_all_sessions(serializer.validated_data["user"])
        return Response({"detail": "Password set. You can log in now."}, status=status.HTTP_200_OK)


def revoke_all_sessions(user):
    """Blacklist every refresh token the user holds: a new password signs them out on every device.
    (Access tokens still run out on their own within ACCESS_TOKEN_LIFETIME.)"""
    BlacklistedToken.objects.bulk_create(
        [BlacklistedToken(token=t) for t in OutstandingToken.objects.filter(user=user, blacklistedtoken__isnull=True)],
        ignore_conflicts=True,
    )


class LogoutView(APIView):
    """Revoke this device's refresh token. Works with an expired access token too (the refresh token is the proof),
    and always answers 204 so signing out never fails on the client."""

    permission_classes = [AllowAny]
    authentication_classes = []
    throttle_classes = [LoginIPThrottle]

    def post(self, request):
        raw = request.data.get("refresh")
        if raw:
            try:
                RefreshToken(raw).blacklist()
            except TokenError:
                pass  # already expired, malformed or revoked: nothing left to revoke
        return Response(status=status.HTTP_204_NO_CONTENT)
