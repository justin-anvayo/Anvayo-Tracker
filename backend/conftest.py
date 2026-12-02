from datetime import date

import pytest
from rest_framework.test import APIClient

from apps.accounts.models import Role, User
from apps.employees.models import Department, Employee


@pytest.fixture
def department(db):
    return Department.objects.create(name="Engineering")


def make_employee(email, role, department, code, manager=None):
    user = User.objects.create_user(email=email, password="Str0ng!Pass", first_name=email.split("@")[0].title(),
                                    last_name="Test", role=role)
    return Employee.objects.create(user=user, emp_code=code, department=department, designation="Staff",
                                   join_date=date(2026, 1, 1), manager=manager)


@pytest.fixture
def hr(department):
    return make_employee("hr@test.com", Role.HR, department, "T001")


@pytest.fixture
def manager(department):
    return make_employee("mgr@test.com", Role.MANAGER, department, "T002")


@pytest.fixture
def developer(department):
    return make_employee("dev@test.com", Role.DEVELOPER, department, "T003")


@pytest.fixture
def client_for():
    def _client(employee):
        c = APIClient()
        c.force_authenticate(employee.user)
        return c
    return _client


@pytest.fixture(autouse=True)
def _fresh_cache():
    """Rate limits and presence live in the cache: start every test clean."""
    from django.core.cache import cache

    cache.clear()
    yield
    cache.clear()
