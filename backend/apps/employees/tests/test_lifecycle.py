"""Employee lifecycle, history, privacy, directory filters, export and the HR overview."""
from datetime import date, timedelta

import pytest

from apps.accounts.models import Role
from apps.employees.models import Employee, EmployeeHistory
from apps.notifications.models import Notification
from apps.projects.models import Issue, Project
from conftest import make_employee

pytestmark = pytest.mark.django_db(transaction=True)

Kind = EmployeeHistory.Kind


def register(client, department, **extra):
    data = {"first_name": "Neha", "last_name": "Patel", "email": "neha@test.com", "role": "developer",
            "department": department.id, "designation": "Engineer", "join_date": "2026-11-02", **extra}
    res = client.post("/api/employees/", data, format="json")
    assert res.status_code == 201, res.data
    return Employee.objects.get(pk=res.data["id"])


def kinds(employee):
    return list(employee.history.order_by("id").values_list("kind", flat=True))


def test_employee_id_is_automatic_and_sequential(hr, department, client_for):
    make_employee("seed@test.com", Role.DEVELOPER, department, "EMP041")
    c = client_for(hr)
    a = register(c, department, emp_code="HACK")  # a supplied code is ignored
    b = register(c, department, email="second@test.com")
    assert (a.emp_code, b.emp_code) == ("EMP042", "EMP043")


def test_registration_records_joining_and_activation(hr, department, client_for):
    import re

    from django.core import mail
    from rest_framework.test import APIClient

    emp = register(client_for(hr), department)
    assert kinds(emp) == [Kind.JOINED]
    uid, token = re.search(r"uid=(\S+)&token=(\S+)", mail.outbox[-1].body).groups()
    APIClient().post("/api/auth/set-password/", {"uid": uid, "token": token, "password": "Tr@cker-2026!"})
    assert kinds(emp) == [Kind.JOINED, Kind.ACTIVATED]
    assert client_for(hr).get(f"/api/employees/{emp.id}/").data["account_status"] == "active"


def test_transfer_promotion_and_role_change_are_recorded(hr, manager, developer, department, client_for):
    from apps.employees.models import Department

    design = Department.objects.create(name="Design")
    res = client_for(hr).patch(f"/api/employees/{developer.id}/", {
        "department": design.id, "designation": "Senior Engineer", "manager": manager.id, "role": "qa",
        "employment_type": "contract", "effective_date": "2026-12-15",
    }, format="json")
    assert res.status_code == 200, res.data
    rows = {h.kind: h for h in developer.history.all()}
    assert rows[Kind.DEPARTMENT].old_value == "Engineering" and rows[Kind.DEPARTMENT].new_value == "Design"
    assert rows[Kind.DESIGNATION].new_value == "Senior Engineer"
    assert rows[Kind.MANAGER].new_value == manager.user.full_name
    assert rows[Kind.ROLE].new_value == "QA Engineer"
    assert rows[Kind.EMPLOYMENT_TYPE].new_value == "Contract"
    assert all(h.effective_date == date(2026, 12, 15) and h.changed_by == hr.user for h in rows.values())
    assert Notification.objects.filter(recipient=developer.user, verb="job_changed").exists()


def test_no_history_row_when_nothing_changes(hr, developer, client_for):
    client_for(hr).patch(f"/api/employees/{developer.id}/", {"designation": developer.designation}, format="json")
    assert not developer.history.exists()


def test_resign_withdraw_and_offboard_flow(hr, manager, developer, client_for):
    developer.manager = manager
    developer.save()
    c = client_for(hr)
    last_day = date.today() + timedelta(days=30)

    res = c.post(f"/api/employees/{developer.id}/resign/", {"exit_date": last_day.isoformat(), "reason": "Higher studies"}, format="json")
    assert res.status_code == 200 and res.data["status"] == "notice"
    assert Notification.objects.filter(recipient=manager.user, verb="team_member_leaving").exists()
    developer.user.refresh_from_db()
    assert developer.user.is_active  # still working their notice

    assert c.post(f"/api/employees/{developer.id}/withdraw-resignation/").data["status"] == "active"
    c.post(f"/api/employees/{developer.id}/resign/", {"exit_date": last_day.isoformat()}, format="json")
    res = c.post(f"/api/employees/{developer.id}/offboard/", {}, format="json")
    assert res.status_code == 200, res.data
    developer.refresh_from_db()
    developer.user.refresh_from_db()
    assert developer.status == "resigned" and developer.exit_date == last_day and not developer.user.is_active
    assert kinds(developer)[:3] == [Kind.RESIGNATION, Kind.RESIGNATION_WITHDRAWN, Kind.RESIGNATION]
    assert Kind.EXIT in kinds(developer)
    assert Employee.objects.filter(pk=developer.pk).exists()  # never deleted


def test_offboarding_hands_over_reports_and_issues(hr, manager, developer, department, client_for):
    developer.manager = manager
    developer.save()
    boss = make_employee("boss@test.com", Role.MANAGER, department, "T050")
    manager.manager = boss
    manager.save()
    project = Project.objects.create(key="WEB", name="Web")
    project.members.add(manager.user)
    issue = Issue.objects.create(project=project, title="Half done", assignee=manager.user)

    c = client_for(hr)
    impact = c.get(f"/api/employees/{manager.id}/offboard/").data
    assert impact["open_issues"] == 1 and impact["direct_reports"][0]["id"] == developer.id
    assert impact["suggested_manager"] == boss.id

    res = c.post(f"/api/employees/{manager.id}/offboard/", {"reason": "Moved city"}, format="json")
    assert res.data["reports_moved"] == 1 and res.data["issues_unassigned"] == 1
    developer.refresh_from_db()
    issue.refresh_from_db()
    assert developer.manager == boss and issue.assignee is None
    assert developer.history.filter(kind=Kind.MANAGER, new_value=boss.user.full_name).exists()


def test_offboard_with_explicit_no_manager(hr, manager, developer, client_for):
    boss_less = developer
    boss_less.manager = manager
    boss_less.save()
    client_for(hr).post(f"/api/employees/{manager.id}/offboard/", {"new_manager": None}, format="json")
    boss_less.refresh_from_db()
    assert boss_less.manager is None


def test_status_changes_must_use_lifecycle_actions(hr, developer, client_for):
    res = client_for(hr).patch(f"/api/employees/{developer.id}/", {"status": "resigned"}, format="json")
    assert res.status_code == 400 and "Offboard" in str(res.data["status"])
    res = client_for(hr).patch(f"/api/employees/{developer.id}/", {"status": "on_leave"}, format="json")
    assert res.status_code == 200


def test_lifecycle_is_hr_only_and_not_on_yourself(hr, manager, developer, client_for):
    last_day = (date.today() + timedelta(days=10)).isoformat()
    assert client_for(manager).post(f"/api/employees/{developer.id}/resign/", {"exit_date": last_day}, format="json").status_code == 403
    assert client_for(manager).get(f"/api/employees/{developer.id}/offboard/").status_code == 403
    assert client_for(hr).post(f"/api/employees/{hr.id}/resign/", {"exit_date": last_day}, format="json").status_code == 400


def test_privacy_of_contact_emergency_and_history(hr, manager, developer, department, client_for):
    developer.manager = manager
    developer.phone, developer.emergency_contact_name, developer.emergency_contact_phone = "+91 1", "Asha", "+91 2"
    developer.save()
    peer = make_employee("peer@test.com", Role.DEVELOPER, department, "T051")
    url = f"/api/employees/{developer.id}/"

    as_peer = client_for(peer).get(url).data
    assert as_peer["phone"] == "" and as_peer["emergency_contact_name"] is None and as_peer["profile_completion"] is None
    assert client_for(peer).get(url + "history/").status_code == 403

    as_mgr = client_for(manager).get(url).data
    assert as_mgr["phone"] == "+91 1" and as_mgr["emergency_contact_name"] is None  # manager: contact, not emergency
    assert client_for(manager).get(url + "history/").status_code == 200

    for viewer in (hr, developer):
        data = client_for(viewer).get(url).data
        assert data["emergency_contact_name"] == "Asha"


def test_former_employees_visible_to_hr_only(hr, developer, client_for):
    client_for(hr).delete(f"/api/employees/{developer.id}/")
    assert client_for(hr).get(f"/api/employees/{developer.id}/").status_code == 200
    other = make_employee("other@test.com", Role.MANAGER, developer.department, "T052")
    assert client_for(other).get(f"/api/employees/{developer.id}/").status_code == 404


def test_employee_completes_own_profile(developer, client_for):
    c = client_for(developer)
    before = c.get("/api/employees/me/").data["profile_completion"]
    assert before["percent"] < 100
    res = c.patch("/api/employees/me/", {
        "phone": "+91 98765 43210", "skills": "react,  Django ,,testing", "experience_years": "3.5",
        "emergency_contact_name": "Asha", "emergency_contact_relation": "Mother", "emergency_contact_phone": "+91 1",
        "designation": "CTO", "role": "super_admin",  # ignored: job details are HR's
    }, format="json")
    assert res.status_code == 200
    developer.refresh_from_db()
    developer.user.refresh_from_db()
    assert developer.skills == "react, Django, testing" and developer.designation == "Staff"
    assert developer.user.role == Role.DEVELOPER
    assert res.data["profile_completion"]["missing"] == ["Profile photo"]


def test_directory_filters_search_sort_and_export(hr, manager, developer, department, client_for):
    developer.skills = "Flutter, Dart"
    developer.employment_type = "intern"
    developer.save()
    c = client_for(hr)
    assert [e["id"] for e in c.get("/api/employees/?search=flutter").data["results"]] == [developer.id]
    assert [e["id"] for e in c.get("/api/employees/?employment_type=intern").data["results"]] == [developer.id]
    assert c.get("/api/employees/?no_manager=true").data["count"] == 3
    assert c.get("/api/employees/?role=manager").data["results"][0]["id"] == manager.id
    names = [e["first_name"] for e in c.get("/api/employees/?ordering=-user__first_name").data["results"]]
    assert names == sorted(names, reverse=True)

    res = c.get("/api/employees/export/?employment_type=intern")
    assert res.status_code == 200 and res["Content-Type"].startswith("text/csv")
    rows = res.content.decode("utf-8-sig").strip().splitlines()
    assert rows[0].startswith("Employee ID,") and len(rows) == 2 and "Flutter" in rows[1]
    assert client_for(developer).get("/api/employees/export/").status_code == 403


def test_overview_for_hr(hr, manager, developer, department, client_for):
    today = date.today()
    developer.join_date = today.replace(year=today.year - 2) + timedelta(days=5)
    developer.manager = manager
    developer.save()
    data = client_for(hr).get("/api/employees/overview/").data
    assert data["totals"]["total"] == 3
    assert data["totals"]["without_manager"] == 2  # hr and manager; super admins are left out
    assert any(a["id"] == developer.id and a["years"] == 2 for a in data["anniversaries"])
    assert {r["role"]: r["count"] for r in data["by_role"]}["developer"] == 1
    assert client_for(developer).get("/api/employees/overview/").status_code == 403
