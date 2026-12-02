from rest_framework.permissions import SAFE_METHODS, BasePermission

from .rbac import has


def HasPerm(perm: str, read_only_for_all: bool = False):
    """Permission class requiring `perm`; with read_only_for_all, any logged-in user may read."""

    class _HasPerm(BasePermission):
        message = "Your role can't do this."

        def has_permission(self, request, view):
            user = request.user
            if not (user and user.is_authenticated):
                return False
            if read_only_for_all and request.method in SAFE_METHODS:
                return True
            return has(user, perm)

    _HasPerm.__name__ = f"HasPerm_{perm}"
    return _HasPerm

