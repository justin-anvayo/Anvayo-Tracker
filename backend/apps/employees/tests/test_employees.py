import re

import pytest
from django.core import mail

from apps.accounts.models import User
from apps.notifications.models import Notification

pytestmark = pytest.mark.django_db(transaction=True)  # on_commit hooks must run


def payload(department, manager=None, **extra):
    data = {
        "emp_code": "E100", "first_name": "Neha", "last_name": "Patel", "email": "Neha@Test.com",
        "role": "developer", "department": department.id, "designation": "QA Engineer",
        "join_date": "2026-12-01", "manager": manager.id if manager else None,
    }
    data.update(extra)
    return data


def test_hr_registers_employee_sends_invite_and_notifies_manager(hr, manager, department, client_for):
    res = client_for(hr).post("/api/employees/", payload(department, manager), format="json")
    assert res.status_code == 201, res.data

    user = User.objects.get(email="neha@test.com")
    assert not user.has_usable_password()
    assert len(mail.outbox) == 1 and "set-password" in mail.outbox[0].body

    assert Notification.objects.filter(recipient=user, verb="welcome").exists()
    assert Notification.objects.filter(recipient=manager.user, verb="team_member_joined").exists()


def test_developer_cannot_register_employees(developer, department, client_for):
    res = client_for(developer).post("/api/employees/", payload(department), format="json")
    assert res.status_code == 403


def test_everyone_can_list_employees(developer, hr, client_for):
    res = client_for(developer).get("/api/employees/?search=hr")
    assert res.status_code == 200 and res.data["count"] == 1


def test_duplicate_email_rejected(hr, department, client_for):
    assert client_for(hr).post("/api/employees/", payload(department), format="json").status_code == 201
    res = client_for(hr).post("/api/employees/", payload(department, emp_code="E101"), format="json")
    assert res.status_code == 400 and "email" in res.data


def test_hr_cannot_grant_super_admin(hr, department, client_for):
    res = client_for(hr).post("/api/employees/", payload(department, role="super_admin"), format="json")
    assert res.status_code == 400 and "role" in res.data


def test_invite_link_sets_password_once(hr, department, client_for):
    client_for(hr).post("/api/employees/", payload(department), format="json")
    link = re.search(r"uid=(\S+)&token=(\S+)", mail.outbox[0].body)
    uid, token = link.group(1), link.group(2)

    from rest_framework.test import APIClient
    anon = APIClient()
    ok = anon.post("/api/auth/set-password/", {"uid": uid, "token": token, "password": "Tr@cker-2026!"})
    assert ok.status_code == 200
    login = anon.post("/api/auth/login/", {"email": "neha@test.com", "password": "Tr@cker-2026!"})
    assert login.status_code == 200 and "access" in login.data

    again = anon.post("/api/auth/set-password/", {"uid": uid, "token": token, "password": "An0ther-Pass!"})
    assert again.status_code == 400


def test_offboarding_deactivates_login(hr, developer, client_for):
    res = client_for(hr).delete(f"/api/employees/{developer.id}/")
    assert res.status_code == 204
    developer.refresh_from_db()
    developer.user.refresh_from_db()
    assert developer.status == "resigned" and not developer.user.is_active


def test_manager_change_notifies_employee(hr, manager, developer, client_for):
    res = client_for(hr).patch(f"/api/employees/{developer.id}/", {"manager": manager.id}, format="json")
    assert res.status_code == 200, res.data
    assert Notification.objects.filter(recipient=developer.user, verb="manager_changed").exists()
