"""Every API endpoint except login / refresh / logout (the refresh token is the proof) / set-password must reject anonymous requests."""
import pytest
from django.urls import get_resolver
from rest_framework.test import APIClient

pytestmark = pytest.mark.django_db

PUBLIC = {"api/auth/login/", "api/auth/refresh/", "api/auth/logout/", "api/auth/set-password/", "api/schema/", "api/docs/"}


def api_paths():
    def walk(patterns, prefix=""):
        for p in patterns:
            route = prefix + str(p.pattern)
            if hasattr(p, "url_patterns"):
                yield from walk(p.url_patterns, route)
            elif route.startswith("api/"):
                yield route
    seen = set()
    for route in set(walk(get_resolver().url_patterns)):
        if "<" in route or "(?P" in route or "\\." in route or route.startswith("^"):
            route = (route.replace("<pk>", "1").replace("<int:pk>", "1").replace("<str:op>", "submit")
                     .replace("(?P<pk>[^/.]+)", "1").replace("^", "").replace("$", "").replace("\\.(?P<format>[a-z0-9]+)/?", ""))
            if "<" in route or "(?P" in route:
                continue
        if not route.endswith("/"):
            route += "/"
        if route not in PUBLIC and route not in seen:
            seen.add(route)
            yield route


@pytest.mark.parametrize("route", sorted(api_paths()))
def test_anonymous_is_rejected(route):
    c = APIClient()
    for method in ("get", "post"):
        res = getattr(c, method)("/" + route)
        assert res.status_code in (401, 403, 404, 405), f"{method.upper()} /{route} -> {res.status_code}"
