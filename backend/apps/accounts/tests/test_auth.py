"""Sign-in hardening found by the end-to-end run: login rate limits and refresh after offboarding."""
import pytest
from rest_framework.test import APIClient

pytestmark = pytest.mark.django_db


def login(client, email, password):
    return client.post("/api/auth/login/", {"email": email, "password": password}, format="json")


def test_password_guessing_is_throttled_per_account(developer):
    developer.user.set_password("Right-Pass-2026!")
    developer.user.save()
    c = APIClient()
    codes = [login(c, developer.user.email, f"guess-{i}").status_code for i in range(12)]
    assert codes[:10] == [401] * 10 and codes[10:] == [429, 429]
    # The limit is per account: other people can still sign in from the same place.
    assert login(c, "someone-else@test.com", "x").status_code == 401
    # Different capitalisation is the same account.
    assert login(c, developer.user.email.upper(), "Right-Pass-2026!").status_code == 429


def test_many_accounts_from_one_address_are_throttled(settings):
    c = APIClient()
    codes = [login(c, f"user{i}@test.com", "x").status_code for i in range(32)]
    assert 429 in codes and codes[:30] == [401] * 30


def test_refresh_refused_once_the_account_is_deactivated(developer):
    developer.user.set_password("Right-Pass-2026!")
    developer.user.save()
    c = APIClient()
    tokens = login(c, developer.user.email, "Right-Pass-2026!").data
    assert c.post("/api/auth/refresh/", {"refresh": tokens["refresh"]}, format="json").status_code == 200
    developer.user.is_active = False
    developer.user.save()
    res = c.post("/api/auth/refresh/", {"refresh": tokens["refresh"]}, format="json")
    assert res.status_code == 401 and "access" not in res.data
    assert c.post("/api/auth/refresh/", {"refresh": "garbage"}, format="json").status_code == 401


def _signed_in(c, user):
    user.set_password("Right-Pass-2026!")
    user.save()
    return login(c, user.email, "Right-Pass-2026!").data


def test_logout_revokes_the_refresh_token(developer):
    c = APIClient()
    tokens = _signed_in(c, developer.user)
    other_device = login(c, developer.user.email, "Right-Pass-2026!").data
    assert c.post("/api/auth/logout/", {"refresh": tokens["refresh"]}, format="json").status_code == 204
    res = c.post("/api/auth/refresh/", {"refresh": tokens["refresh"]}, format="json")
    assert res.status_code == 401 and "access" not in res.data
    # Only this device is signed out.
    assert c.post("/api/auth/refresh/", {"refresh": other_device["refresh"]}, format="json").status_code == 200
    # Signing out twice, with garbage, or with nothing never errors.
    for body in ({"refresh": tokens["refresh"]}, {"refresh": "garbage"}, {}):
        assert c.post("/api/auth/logout/", body, format="json").status_code == 204


def test_new_password_signs_out_every_device(developer):
    from django.contrib.auth.tokens import default_token_generator
    from django.utils.encoding import force_bytes
    from django.utils.http import urlsafe_base64_encode

    c = APIClient()
    devices = [_signed_in(c, developer.user)["refresh"], login(c, developer.user.email, "Right-Pass-2026!").data["refresh"]]
    developer.user.refresh_from_db()
    uid = urlsafe_base64_encode(force_bytes(developer.user.pk))
    res = c.post("/api/auth/set-password/", {"uid": uid, "token": default_token_generator.make_token(developer.user),
                                             "password": "Brand-New-Pass-2026!"}, format="json")
    assert res.status_code == 200, res.data
    for refresh in devices:
        assert c.post("/api/auth/refresh/", {"refresh": refresh}, format="json").status_code == 401
    assert login(c, developer.user.email, "Brand-New-Pass-2026!").status_code == 200
