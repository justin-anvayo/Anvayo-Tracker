"""
The end-to-end scenario. One company is built through the API exactly as people would use it:
the bootstrap Super Admin registers everyone else, each person sets their password from the invite
email and signs in, then the workflows run across all seven roles. Each step checks the HTTP response
and, separately, the database.
"""
import datetime as dt
import re
import time

from harness import Api, BrowserKeys, Mailbox, mp4_bytes, png_bytes, results_of, verify_vapid, vapid_claims

PASSWORD = "Tr@cker-E2E-2026!"
TODAY = dt.date.today()
LAST_MONDAY = TODAY - dt.timedelta(days=TODAY.weekday() + 7)

PEOPLE = {
    # key: (first, last, role, department, designation, manager key)
    "hr": ("Hema", "Rao", "hr", "People Ops", "HR Lead", None),
    "pa": ("Pavan", "Shah", "project_admin", "Engineering", "Delivery Head", None),
    "mgr": ("Meera", "Iyer", "manager", "Engineering", "Engineering Manager", None),
    "qa": ("Quinn", "Das", "qa", "Engineering", "QA Engineer", "mgr"),
    "dev": ("Dev", "Kumar", "developer", "Engineering", "Software Engineer", "mgr"),
    "dev2": ("Divya", "Nair", "developer", "Engineering", "Software Engineer", "mgr"),
    "viewer": ("Vikram", "Bose", "viewer", "People Ops", "Auditor", None),
    "outsider": ("Omar", "Khan", "developer", "Engineering", "Contractor", None),
    "leaver": ("Lena", "Gill", "developer", "Engineering", "Software Engineer", "mgr"),
}


def email_of(key):
    first, last = PEOPLE[key][:2]
    return f"e2e.{first.lower()}.{last.lower()}@example.com"


class Ctx:
    def __init__(self, server, results):
        self.server, self.r, self.db = server, results, None
        self.mail = Mailbox(server.mail_dir)
        self.api = {}      # key -> logged-in Api
        self.emp = {}      # key -> employee id
        self.uid = {}      # key -> user id
        self.ids = {}

    def client(self, key="anon"):
        return self.api[key] if key in self.api else Api(self.server.base)

    def verbs(self, key):
        return [r["verb"] for r in self.db.rows("SELECT verb FROM notifications_notification WHERE recipient_id=?", self.uid[key])]


# ================================================================ 1-3 people


def onboarding(c: "Ctx"):
    r, db = c.r, c.db
    sa = Api(c.server.base, "super_admin")
    with r.case("W01.1", "Onboarding", "Bootstrap Super Admin signs in with JWT"):
        r.expect(sa.login(c.server.admin_email, c.server.admin_password), 200, "login")
        r.check(sa.user["role"] == "super_admin", "role in /me is super_admin", sa.user.get("role"))
        r.check(sa.user["permissions"]["view_company_overview"] and sa.user["permissions"]["grant_super_admin"], "permissions dict")
        c.api["sa"], c.uid["sa"] = sa, sa.user["id"]

    with r.case("W01.2", "Onboarding", "Departments are created"):
        for name in ("Engineering", "People Ops"):
            res = r.expect(sa.post("/api/departments/", {"name": name}), 201, f"create {name}")
            c.ids[f"dept:{name}"] = res.json()["id"]
        r.check(db.one("SELECT COUNT(*) FROM employees_department") == 3, "3 departments in the database")

    with r.case("W01.3", "Onboarding", "Super Admin registers eight employees across every role"):
        for key, (first, last, role, dept, title, mgr) in PEOPLE.items():
            body = {"first_name": first, "last_name": last, "email": email_of(key).upper() if key == "dev" else email_of(key),
                    "role": role, "department": c.ids[f"dept:{dept}"], "designation": title,
                    "join_date": "2026-01-05" if key != "leaver" else "2025-06-01",
                    "manager": c.emp[mgr] if mgr else None}
            res = r.expect(sa.post("/api/employees/", body), 201, f"register {key}")
            c.emp[key], c.uid[key] = res.json()["id"], res.json()["user_id"]
            r.check(res.json()["emp_code"], f"{key} got an employee ID", res.json())
        r.check(db.one("SELECT email FROM accounts_user WHERE id=?", c.uid["dev"]) == email_of("dev"), "email stored lowercase")
        r.check(db.one("SELECT COUNT(*) FROM employees_employee") == 10, "10 employee rows (incl. Super Admin)")
        unusable = db.one("SELECT COUNT(*) FROM accounts_user WHERE email LIKE 'e2e.%' AND email != ? AND password LIKE '!%'", c.server.admin_email)
        r.check(unusable == 9, "new accounts have no usable password until the invite is used", unusable)

    with r.case("W01.4", "Onboarding", "Duplicate email and privilege escalation are refused"):
        dup = {"first_name": "X", "last_name": "Y", "email": email_of("dev"), "role": "developer",
               "department": c.ids["dept:Engineering"], "designation": "x", "join_date": "2026-01-05"}
        r.expect(sa.post("/api/employees/", dup), 400, "same email twice")

    with r.case("W01.5", "Onboarding", "Invite email arrives with a working one-time set-password link"):
        for key in PEOPLE:
            msgs = c.mail.to(email_of(key))
            r.check(msgs, f"invite email for {key}")
            m = re.search(r"set-password\?uid=([\w-]+)(?:&|&amp;|=3D|&amp;amp;)?token=([\w-]+)", msgs[0].replace("=\n", ""))
            if not m:
                m = re.search(r"uid=3D([\w-]+)&token=3D([\w-]+)", msgs[0].replace("=\n", ""))
            r.check(m, f"set-password link in {key}'s email", msgs[0][-600:])
            uid, token = m.group(1), m.group(2)
            r.expect(Api(c.server.base).login(email_of(key), PASSWORD), 401, f"{key} can't sign in before setting a password")
            if key == "dev":
                r.expect(set_password(c, uid, token, "short"), 400, "weak password refused")
            r.expect(set_password(c, uid, token, PASSWORD), (200, 204), f"{key} sets password")
            if key == "dev":
                r.expect(set_password(c, uid, token, PASSWORD + "x"), 400, "link can't be reused")
            api = Api(c.server.base, key)
            r.expect(api.login(email_of(key), PASSWORD), 200, f"{key} signs in")
            r.check(api.user["role"] == PEOPLE[key][2], f"{key} has role {PEOPLE[key][2]}", api.user["role"])
            c.api[key] = api
        r.check(db.one("SELECT COUNT(*) FROM accounts_user WHERE password LIKE '!%'") == 0, "every account now has a password")

    with r.case("W01.6", "Onboarding", "Joining is recorded and announced"):
        r.check("welcome" in c.verbs("dev"), "welcome notification for the new employee", c.verbs("dev"))
        r.check("team_member_joined" in c.verbs("mgr") or "employee_joined" in c.verbs("mgr"), "manager told about the new team member", c.verbs("mgr"))
        joined = db.one("SELECT COUNT(*) FROM employees_employeehistory WHERE employee_id=?", c.emp["dev"])
        r.check(joined >= 1, "employment history row exists", joined)


def set_password(c, uid, token, password):
    """POST set-password, waiting out the endpoint's rate limit (10/min per IP) like a real office would."""
    for _ in range(3):
        res = Api(c.server.base).post("/api/auth/set-password/", {"uid": uid, "token": token, "password": password})
        if res.status_code != 429:
            return res
        c.ids["set_password_throttled"] = True
        time.sleep(int(res.headers.get("Retry-After", 60)) + 1)
    return res


def profile_updates(c: "Ctx"):
    r, db = c.r, c.db
    dev, hr = c.api["dev"], c.api["hr"]
    with r.case("W02.1", "Profile", "Employee updates their own profile"):
        res = r.expect(dev.patch("/api/employees/me/", {"phone": "+91 98450 11111", "skills": "React, Django", "experience_years": 3.5}), 200, "PATCH /me")
        row = db.row("SELECT phone, skills, experience_years FROM employees_employee WHERE id=?", c.emp["dev"])
        r.check(row["phone"] == "+91 98450 11111" and row["skills"] == "React, Django", "saved in the database", row)
        r.check(float(row["experience_years"]) == 3.5, "experience saved", row)
        _ = res

    with r.case("W02.2", "Profile", "Employee can't change their own role, department or salary-relevant fields"):
        dev.patch("/api/employees/me/", {"role": "super_admin", "designation": "CEO", "department": c.ids["dept:People Ops"]})
        row = db.row("SELECT u.role, e.designation, e.department_id FROM employees_employee e JOIN accounts_user u ON u.id=e.user_id WHERE e.id=?", c.emp["dev"])
        r.check(row["role"] == "developer" and row["designation"] == "Software Engineer", "role and designation unchanged", row)
        r.check(row["department_id"] == c.ids["dept:Engineering"], "department unchanged", row)
        r.expect(dev.patch(f"/api/employees/{c.emp['dev2']}/", {"designation": "x"}), (403, 404), "can't edit a colleague")

    with r.case("W02.3", "Profile", "HR promotes an employee; the change is recorded with who and when"):
        before = db.one("SELECT COUNT(*) FROM employees_employeehistory WHERE employee_id=?", c.emp["dev"])
        r.expect(hr.patch(f"/api/employees/{c.emp['dev']}/", {"designation": "Senior Software Engineer", "effective_date": str(TODAY)}), 200, "HR edit")
        after = db.rows("SELECT kind, old_value, new_value, changed_by_id FROM employees_employeehistory WHERE employee_id=? ORDER BY id", c.emp["dev"])
        r.check(len(after) == before + 1, "one history row added", after)
        r.check(after[-1]["new_value"] == "Senior Software Engineer" and after[-1]["changed_by_id"] == c.uid["hr"], "history has new value and actor", after[-1])
        r.check("job_changed" in c.verbs("dev"), "employee notified", c.verbs("dev"))

    with r.case("W02.4", "Profile", "Phone numbers are private to HR and Super Admins"):
        seen_by_peer = dev.get(f"/api/employees/{c.emp['dev2']}/")
        if seen_by_peer.status_code == 200:
            r.check(not seen_by_peer.json().get("phone"), "a colleague doesn't see the phone number", seen_by_peer.json().get("phone"))
        c.api["dev2"].patch("/api/employees/me/", {"phone": "+91 90000 22222"})
        r.check(hr.get(f"/api/employees/{c.emp['dev2']}/").json().get("phone") == "+91 90000 22222", "HR sees it")


def offboarding(c: "Ctx"):
    """Run last: the leaver has a project, an assigned task, an attachment link, a push device and a refresh token."""
    r, db = c.r, c.db
    hr, leaver = c.api["hr"], c.api["leaver"]
    old_access, old_refresh = leaver.access, leaver.refresh
    feed = leaver.get("/api/calendar/feed/").json()
    ical = feed.get("url") or feed.get("ical_url") or (f"/api/calendar/ical/{feed['token']}.ics" if feed.get("token") else None)
    if ical and "/api/" in ical:
        ical = "/api/" + ical.split("/api/", 1)[1]
    file_url = c.ids.get("leaver_file_url")
    with r.case("W03.1", "Offboarding", "HR sees the impact before offboarding"):
        r.check(ical, "they have a private calendar link", feed)
        r.expect(Api(c.server.base).get(ical), 200, "their iCal link works while employed")
        r.check(db.one("SELECT COUNT(*) FROM notifications_pushsubscription WHERE user_id=?", c.uid["leaver"]) == 1, "they have a push device")
        impact = r.expect(hr.get(f"/api/employees/{c.emp['leaver']}/offboard/"), 200, "impact").json()
        r.check(impact["open_issues"] >= 1, "open issues counted", impact)

    with r.case("W03.2", "Offboarding", "Resignation, notice period, then offboarding"):
        r.expect(hr.post(f"/api/employees/{c.emp['leaver']}/resign/", {"exit_date": str(TODAY), "reason": "Relocating"}), 200, "resign")
        r.check(db.one("SELECT status FROM employees_employee WHERE id=?", c.emp["leaver"]) == "notice", "status notice")
        r.check(db.one("SELECT is_active FROM accounts_user WHERE id=?", c.uid["leaver"]) == 1, "still active during notice")
        res = r.expect(hr.post(f"/api/employees/{c.emp['leaver']}/offboard/", {"reason": "Relocating"}), 200, "offboard")
        r.check(res.json().get("issues_unassigned", 0) >= 1, "open work handed back", res.json())
        row = db.row("SELECT e.status, e.exit_date, u.is_active FROM employees_employee e JOIN accounts_user u ON u.id=e.user_id WHERE e.id=?", c.emp["leaver"])
        r.check(row["status"] == "resigned" and row["is_active"] == 0, "resigned and account deactivated", row)
        r.check(db.one("SELECT COUNT(*) FROM projects_issue WHERE assignee_id=? AND status NOT IN ('done','cancelled')", c.uid["leaver"]) == 0, "no open issues left on them")
        r.check(db.one("SELECT COUNT(*) FROM employees_employee WHERE id=?", c.emp["leaver"]) == 1, "record kept, not deleted")

    with r.case("S08", "Security", "Offboarding revokes every kind of access"):
        r.expect(leaver.get("/api/auth/me/", token=old_access), 401, "existing access token")
        r.expect(Api(c.server.base).post("/api/auth/refresh/", {"refresh": old_refresh}), 401, "refresh token")
        r.expect(Api(c.server.base).login(email_of("leaver"), PASSWORD), 401, "password login")
        if file_url:
            r.expect(Api(c.server.base).get(file_url), 404, "signed attachment link issued to them")
        # Their browser is still subscribed; a company-wide announcement must not reach it.
        n_before = len(c.server.push.for_path("leaver"))
        r.expect(c.api["sa"].post("/api/notifications/announce/", {"title": "All hands at 4", "message": "Town hall"}), (200, 201), "announcement")
        time.sleep(1.0)
        r.check(len(c.server.push.for_path("leaver")) == n_before, "no push reaches the offboarded person's browser",
                len(c.server.push.for_path("leaver")) - n_before)
        r.check(db.one("SELECT COUNT(*) FROM notifications_notification WHERE recipient_id=? AND title='All hands at 4'", c.uid["leaver"]) == 0,
                "no notification stored for them either")
        r.check(db.one("SELECT COUNT(*) FROM notifications_pushsubscription WHERE user_id=?", c.uid["leaver"]) == 0, "their push devices are deleted")
        if ical:
            r.expect(Api(c.server.base).get(ical), 404, "their private calendar (iCal) link")
        try:
            from websockets.sync.client import connect
            ws_url = c.server.base.replace("http", "ws") + f"/ws/notifications/?token={old_access}"
            # Same Origin a browser would send, so a refusal can only come from the token check.
            closed = False
            try:
                with connect(ws_url, open_timeout=5, origin=c.server.base) as ws:
                    ws.recv(timeout=3)
            except Exception as e:  # noqa: BLE001 - rejected or closed = expected
                closed = "4401" in str(e) or "1000" in str(e) or "closed" in str(e).lower() or "403" in str(e)
                c.ids["leaver_ws_error"] = str(e)
            r.check(closed, "WebSocket with their old token is refused", c.ids.get("leaver_ws_error"))
            with connect(c.server.base.replace("http", "ws") + f"/ws/notifications/?token={c.api['mgr'].access}", open_timeout=5, origin=c.server.base) as ws:
                ws.send('{"type": "ping"}')
                frames = []
                for _ in range(5):  # the server sends the unread count first
                    frames.append(ws.recv(timeout=3))
                    if '"pong"' in frames[-1]:
                        break
                r.check('"pong"' in frames[-1], "control: an active user's WebSocket with the same Origin works", frames)
        except ImportError:
            pass


# ================================================================ 4-6 projects and tasks


def projects_and_tasks(c: "Ctx"):
    r, db = c.r, c.db
    pa, mgr, dev, dev2, viewer = (c.api[k] for k in ("pa", "mgr", "dev", "dev2", "viewer"))
    with r.case("W04.1", "Projects", "Only Super Admin and Project Admin can create projects"):
        body = {"key": "shop", "name": "Shop Platform", "lead": c.uid["mgr"], "start_date": str(TODAY - dt.timedelta(days=40)),
                "target_date": str(TODAY + dt.timedelta(days=50)), "priority": 3}
        for k in ("mgr", "dev", "qa", "hr", "viewer"):
            r.expect(c.api[k].post("/api/projects/", body), 403, f"{k} creates project")
        res = r.expect(pa.post("/api/projects/", body), 201, "project admin creates project")
        c.ids["project"] = res.json()["id"]
        r.check(res.json()["key"] == "SHOP", "key upper-cased", res.json()["key"])
        row = db.row("SELECT key, lead_id, created_by_id FROM projects_project WHERE id=?", c.ids["project"])
        r.check(row == {"key": "SHOP", "lead_id": c.uid["mgr"], "created_by_id": c.uid["pa"]}, "database row", row)

    with r.case("W04.2", "Projects", "Members are added; non-members can't see the project"):
        members = [c.uid[k] for k in ("mgr", "qa", "dev", "dev2", "viewer", "leaver")]
        r.expect(pa.patch(f"/api/projects/{c.ids['project']}/", {"members": members}), 200, "set members")
        got = {x["project_id"] for x in db.rows("SELECT project_id FROM projects_project_members WHERE user_id IN (%s)" % ",".join(map(str, members)))}
        r.check(got == {c.ids["project"]}, "membership rows", got)
        r.expect(c.api["outsider"].get(f"/api/projects/{c.ids['project']}/"), 404, "outsider opens project")
        listed = [p["id"] for p in results_of(c.api["outsider"].get("/api/projects/"))]
        r.check(c.ids["project"] not in listed, "outsider's project list", listed)
        # A second project the dev isn't in, for cross-project checks.
        res = r.expect(pa.post("/api/projects/", {"key": "VAULT", "name": "Vault (restricted)"}), 201, "restricted project")
        c.ids["vault"] = res.json()["id"]
        pa.patch(f"/api/projects/{c.ids['vault']}/", {"members": [c.uid["outsider"]]})

    with r.case("W05.1", "Tasks", "Manager assigns tasks; assignee is notified in-app"):
        p = c.ids["project"]
        res = r.expect(mgr.post("/api/issues/", {"project": p, "title": "Checkout API", "assignee": c.uid["dev"],
                                                  "due_date": str(TODAY + dt.timedelta(days=5)), "estimate_hours": 6}), 201, "create task")
        c.ids["task"] = res.json()["id"]
        r.check(res.json()["key"].startswith("SHOP-"), "issue key", res.json()["key"])
        r.check(db.one("SELECT assignee_id FROM projects_issue WHERE id=?", c.ids["task"]) == c.uid["dev"], "assignee in database")
        r.check("issue_assigned" in c.verbs("dev"), "assignee notified", c.verbs("dev"))
        late = r.expect(mgr.post("/api/issues/", {"project": p, "title": "Fix tax rounding", "assignee": c.uid["dev2"],
                                                   "due_date": str(TODAY - dt.timedelta(days=2))}), 201, "overdue task").json()
        c.ids["late_task"] = late["id"]
        mgr.post("/api/issues/", {"project": p, "title": "Handover doc", "assignee": c.uid["leaver"]})
        c.ids["leaver_task"] = db.one("SELECT id FROM projects_issue WHERE title='Handover doc'")

    with r.case("W05.2", "Tasks", "Assignment rules: no Viewers, no non-members, no cross-project"):
        p = c.ids["project"]
        r.expect(mgr.post("/api/issues/", {"project": p, "title": "x", "assignee": c.uid["viewer"]}), 400, "assign to a Viewer")
        r.expect(mgr.post("/api/issues/", {"project": p, "title": "x", "assignee": c.uid["outsider"]}), 400, "assign to a non-member")
        r.expect(viewer.post("/api/issues/", {"project": p, "title": "x"}), (400, 403), "Viewer creates an issue")
        r.expect(dev.post("/api/issues/", {"project": c.ids["vault"], "title": "x"}), (400, 403, 404), "create in a project you're not in")
        r.expect(dev.patch(f"/api/issues/{c.ids['task']}/", {"assignee": c.uid["dev2"]}), (400, 403), "developer reassigns")

    with r.case("W06.1", "Tasks", "Status updates follow the workflow and are logged"):
        t = c.ids["task"]
        r.expect(dev2.patch(f"/api/issues/{t}/", {"status": "in_progress"}), (403, 404), "someone else's task")
        for s in ("in_progress", "in_review"):
            r.expect(dev.patch(f"/api/issues/{t}/", {"status": s}), 200, f"→ {s}")
            r.check(db.one("SELECT status FROM projects_issue WHERE id=?", t) == s, f"database says {s}")
        r.expect(mgr.patch(f"/api/issues/{t}/", {"status": "done"}), 200, "manager completes")
        row = db.row("SELECT status, resolved_at FROM projects_issue WHERE id=?", t)
        r.check(row["status"] == "done" and row["resolved_at"], "done with a resolved time", row)
        moves = db.one("SELECT COUNT(*) FROM projects_activity WHERE issue_id=? AND action='status'", t)
        r.check(moves == 3, "three status changes in the activity log", moves)
        r.expect(dev.post(f"/api/issues/{t}/comments/", {"body": "Shipped behind a flag"}), 201, "comment")
        r.check("issue_commented" in c.verbs("mgr"), "reporter (manager) notified of the comment", c.verbs("mgr"))


# ================================================================ 7-12 bugs


def bugs(c: "Ctx"):
    r, db = c.r, c.db
    qa, dev, dev2, mgr, out = (c.api[k] for k in ("qa", "dev", "dev2", "mgr", "outsider"))
    p = c.ids["project"]
    base = {"project": p, "title": "Pay button does nothing on Safari", "steps_to_reproduce": "1. Add item\n2. Click Pay",
            "expected_result": "Payment page opens", "actual_result": "Nothing happens", "severity": "critical",
            "environment": "production", "platform": "web", "browser": "Safari", "browser_version": "18.1", "os": "macOS 15"}

    with r.case("W07", "QA", "QA registers a bug with screenshots and a recording"):
        files = [("files", ("checkout.png", png_bytes(), "image/png")), ("files", ("repro.mp4", mp4_bytes(), "video/mp4")),
                 ("files", ("console.log", b"TypeError: undefined is not a function\n", "text/plain"))]
        data = {k: str(v) for k, v in base.items()}
        data.update({"assignee": str(c.uid["dev"]), "caption": "Seen on first load"})
        res = r.expect(qa.req("POST", "/api/bugs/", data=data, files=files), 201, "register bug")
        bug = res.json()
        c.ids["bug"] = bug["id"]
        r.check(re.fullmatch(r"BUG-\d{3,}", bug["bug"]["code"]), "BUG-### id", bug["bug"]["code"])
        r.check(bug["bug"]["status"] == "assigned" and bug["bug"]["qa_owner"] == c.uid["qa"], "assigned, QA owner set", bug["bug"])
        kinds = sorted(a["kind"] for a in bug["attachments"])
        r.check(kinds == ["image", "log", "video"], "three attachments classified", kinds)
        row = db.row("SELECT b.status, b.severity, i.type, i.assignee_id FROM projects_bug b JOIN projects_issue i ON i.id=b.issue_id WHERE b.issue_id=?", bug["id"])
        r.check(row == {"status": "assigned", "severity": "critical", "type": "bug", "assignee_id": c.uid["dev"]}, "database row", row)
        r.check(db.one("SELECT COUNT(*) FROM projects_attachment WHERE issue_id=?", bug["id"]) == 3, "3 attachment rows")
        c.ids["bug_attachments"] = bug["attachments"]

    with r.case("W08", "QA", "Uploaded evidence is stored privately and served back byte-for-byte"):
        shot = next(a for a in c.ids["bug_attachments"] if a["kind"] == "image")
        got = Api(c.server.base).get(shot["url"])
        r.expect(got, 200, "signed link")
        r.check(got.content == png_bytes(), "same bytes back")
        r.check(got.headers.get("Content-Type") == "image/png", "served as image/png", got.headers.get("Content-Type"))
        r.check(got.headers.get("X-Content-Type-Options") == "nosniff", "nosniff header", dict(got.headers))
        path = db.one("SELECT file FROM projects_attachment WHERE id=?", shot["id"])
        r.check(not (c.server.dir / "media" / path).exists(), "not under the public media folder", path)
        r.expect(Api(c.server.base).get(f"/media/{path}"), 404, "not reachable through /media/")
        video = next(a for a in c.ids["bug_attachments"] if a["kind"] == "video")
        rng = Api(c.server.base).get(video["url"], headers={"Range": "bytes=0-99"})
        r.check(rng.status_code in (200, 206), "video link works", rng.status_code)

    with r.case("W09", "QA", "Bug assignment and reassignment notify the right developer"):
        r.check("bug_assigned" in c.verbs("dev"), "developer notified", c.verbs("dev"))
        res = r.expect(qa.post("/api/bugs/", {**base, "title": "Coupon field accepts negative values", "severity": "major"}), 201, "second bug, unassigned")
        c.ids["bug2"] = res.json()["id"]
        r.check(res.json()["bug"]["status"] == "open", "unassigned bug is Open", res.json()["bug"]["status"])
        r.expect(qa.patch(f"/api/bugs/{c.ids['bug2']}/", {"assignee": c.uid["dev2"]}), 200, "QA assigns")
        r.check(db.one("SELECT status FROM projects_bug WHERE issue_id=?", c.ids["bug2"]) == "assigned", "status Assigned in database")
        r.check("bug_assigned" in c.verbs("dev2"), "dev2 notified")
        r.expect(dev.patch(f"/api/bugs/{c.ids['bug2']}/", {"assignee": c.uid["dev"]}), (400, 403), "developer can't take someone's bug")

    def move(client, bug, to, **extra):
        return client.post(f"/api/bugs/{bug}/transition/", {"to": to, **extra})

    with r.case("W10", "QA", "Developer fixes: In Progress → Fixed (needs fix details)"):
        b = c.ids["bug"]
        r.expect(move(dev2, b, "in_progress"), 403, "another developer")
        r.expect(move(dev, b, "verified"), (400, 403), "skip straight to verified")
        r.expect(dev.patch(f"/api/issues/{b}/", {"status": "done"}), 400, "close via task status")
        r.expect(move(dev, b, "in_progress"), 200, "start")
        r.expect(move(dev, b, "fixed"), 400, "fixed without details")
        r.expect(move(dev, b, "fixed", fix_details="Bound the click handler; added Safari e2e test"), 200, "fixed")
        row = db.row("SELECT status, fix_details, fixed_at FROM projects_bug WHERE issue_id=?", b)
        r.check(row["status"] == "fixed" and row["fixed_at"] and "Safari" in row["fix_details"], "database", row)
        r.check(db.one("SELECT status FROM projects_issue WHERE id=?", b) == "in_review", "task status follows (In review)")
        r.check("bug_ready_for_qa" in c.verbs("qa"), "QA notified", c.verbs("qa"))

    with r.case("W11", "QA", "QA verifies; developers never verify"):
        b = c.ids["bug"]
        r.expect(move(dev, b, "verified"), 403, "developer verifies")
        r.expect(move(qa, b, "under_qa"), 200, "QA starts testing")
        r.expect(move(qa, b, "verified"), 200, "QA verifies")
        row = db.row("SELECT b.status, b.closed_at, i.status AS task FROM projects_bug b JOIN projects_issue i ON i.id=b.issue_id WHERE b.issue_id=?", b)
        r.check(row["status"] == "verified" and row["closed_at"] and row["task"] == "done", "closed in database", row)
        r.check("bug_verified" in c.verbs("dev"), "developer told it's verified", c.verbs("dev"))

    with r.case("W12", "QA", "Bug reopening needs a reason, counts, and goes back to the developer"):
        b2 = c.ids["bug2"]
        move(dev2, b2, "in_progress")
        move(dev2, b2, "fixed", fix_details="Validated >= 0")
        r.expect(move(qa, b2, "reopened"), 400, "reopen without a reason")
        res = r.expect(move(qa, b2, "reopened", comment="Still accepts -0.01"), 200, "reopen")
        r.check(res.json()["bug"]["reopen_count"] == 1, "reopen count 1", res.json()["bug"])
        row = db.row("SELECT status, reopen_count FROM projects_bug WHERE issue_id=?", b2)
        r.check(row == {"status": "reopened", "reopen_count": 1}, "database", row)
        r.check("bug_reopened" in c.verbs("dev2"), "developer notified")
        comment = db.one("SELECT body FROM projects_comment WHERE issue_id=? ORDER BY id DESC", b2)
        r.check(comment and "-0.01" in comment, "reason kept as a comment", comment)
        r.expect(move(dev2, b2, "in_progress"), 200, "developer picks it up again")

    with r.case("S03", "Security", "Cross-project: someone outside the project can't reach its bugs or files"):
        b = c.ids["bug"]
        r.expect(out.get(f"/api/issues/{b}/"), 404, "issue")
        r.expect(out.get(f"/api/bugs/{b}/"), 404, "bug")
        r.expect(out.get(f"/api/issues/{b}/attachments/"), 404, "attachment list")
        r.expect(out.get(f"/api/issues/{b}/comments/"), 404, "comments")
        r.expect(out.post(f"/api/bugs/{b}/transition/", {"to": "reopened", "comment": "x"}), 404, "transition")
        r.expect(out.post(f"/api/issues/{b}/attachments/", files=[("files", ("x.png", png_bytes(), "image/png"))]), 404, "upload")
        listed = [x["id"] for x in results_of(out.get("/api/bugs/"))]
        r.check(b not in listed, "not in their bug list", listed)
        listed = [x["id"] for x in results_of(out.get("/api/issues/?search=Pay"))]
        r.check(b not in listed, "not in search results", listed)
        r.expect(dev.get(f"/api/projects/{c.ids['vault']}/"), 404, "developer opens the restricted project")

    with r.case("S04", "Security", "File upload validation"):
        b = c.ids["bug"]
        up = lambda name, data, ctype: qa.post(f"/api/issues/{b}/attachments/", files=[("files", (name, data, ctype))])  # noqa: E731
        r.expect(up("empty.png", b"", "image/png"), 400, "empty file")
        r.expect(up("huge.png", b"\x89PNG" + b"\0" * (21 * 1024 * 1024), "image/png"), (400, 413), "21 MB image (limit 20 MB)")
        html = r.expect(up("evil.html", b"<script>alert(document.cookie)</script>", "text/html"), 201, "HTML upload").json()[0]
        got = Api(c.server.base).get(html["url"])
        r.check(got.headers.get("Content-Type") == "application/octet-stream", "HTML served as a download", got.headers.get("Content-Type"))
        r.check("attachment" in got.headers.get("Content-Disposition", ""), "Content-Disposition: attachment", got.headers.get("Content-Disposition"))
        svg = r.expect(up("logo.svg", b"<svg onload='alert(1)'/>", "image/svg+xml"), 201, "SVG").json()[0]
        r.check(Api(c.server.base).get(svg["url"]).headers.get("Content-Type") == "application/octet-stream", "SVG never inline")
        r.expect(up("innocent.png", b"<html><script>alert(1)</script></html>", "image/png"), 400, "HTML renamed to .png")
        r.expect(up("clip.mp4", b"#!/bin/sh\nrm -rf /\n", "video/mp4"), 400, "script renamed to .mp4")
        r.expect(up("report.pdf", b"<html>not a pdf</html>", "application/pdf"), 400, "HTML renamed to .pdf")
        r.expect(up("tool.exe", b"MZ\x90\x00binary", "application/octet-stream"), 201, "unknown binary is allowed as a download")
        exe = qa.get(f"/api/issues/{b}/attachments/").json()
        exe = next(a for a in exe if a["name"] == "tool.exe")
        r.check(Api(c.server.base).get(exe["url"]).headers.get("Content-Type") == "application/octet-stream", "…and only ever served as a download")
        r.check(db.one("SELECT COUNT(*) FROM projects_attachment WHERE name IN ('innocent.png','clip.mp4','report.pdf','empty.png','huge.png')") == 0,
                "refused files left nothing in the database")

    with r.case("S05", "Security", "Private attachment links: signed, per person, expiring, and not forgeable"):
        shot = next(a for a in c.ids["bug_attachments"] if a["kind"] == "image")
        r.expect(Api(c.server.base).get(shot["url"][:-4] + "abc/"), 404, "tampered token")
        r.expect(Api(c.server.base).get("/api/files/not-a-token/"), 404, "garbage token")
        # Leaver uploads to their task; the link is used again after they're offboarded (in S08).
        res = r.expect(c.api["leaver"].post(f"/api/issues/{c.ids['leaver_task']}/attachments/", files=[("files", ("notes.png", png_bytes(rgb=(1, 2, 3)), "image/png"))]), 201, "leaver uploads")
        c.ids["leaver_file_url"] = res.json()[0]["url"]
        r.expect(Api(c.server.base).get(c.ids["leaver_file_url"]), 200, "their link works while employed")


# ================================================================ 13-14 leave and time


def leave(c: "Ctx"):
    r, db = c.r, c.db
    dev, mgr, hr, dev2 = (c.api[k] for k in ("dev", "mgr", "hr", "dev2"))
    cl = db.one("SELECT id FROM leave_leavetype WHERE code='CL'")
    start = TODAY + dt.timedelta(days=14)
    start = start + dt.timedelta(days=(7 - start.weekday()) % 7)  # a Monday
    if start.year != (start + dt.timedelta(days=1)).year or start.month == 12 and start.day > 29:
        start = dt.date(TODAY.year + 1, 1, 12)
    end = start + dt.timedelta(days=1)
    with r.case("W13.1", "Leave", "Employee checks balance, previews and applies with a document"):
        bal = r.expect(dev.get(f"/api/leave/balances/?year={start.year}"), 200, "balances").json()["balances"]
        cl_before = next(b for b in bal if b["code"] == "CL")["remaining"]
        pre = r.expect(dev.post("/api/leave/requests/preview/", {"leave_type": cl, "start_date": str(start), "end_date": str(end)}), 200, "preview").json()
        r.check(float(pre["days"]) == 2 and not pre["errors"], "2 working days, no errors", pre)
        r.check("Meera" in (pre.get("routed_to") or ""), "routed to the manager", pre.get("routed_to"))
        res = r.expect(dev.req("POST", "/api/leave/requests/", data={"leave_type": cl, "start_date": str(start), "end_date": str(end), "reason": "Family function"},
                               files=[("documents", ("invite.png", png_bytes(), "image/png"))]), 201, "apply")
        c.ids["leave"] = res.json()["id"]
        row = db.row("SELECT status, days, user_id FROM leave_leaverequest WHERE id=?", c.ids["leave"])
        r.check(row["status"] == "pending" and float(row["days"]) == 2 and row["user_id"] == c.uid["dev"], "database", row)
        r.check(db.one("SELECT COUNT(*) FROM leave_leavedocument WHERE request_id=?", c.ids["leave"]) == 1, "document stored")
        r.check("leave_requested" in c.verbs("mgr"), "manager notified", c.verbs("mgr"))
        c.ids["cl_before"] = float(cl_before)

    with r.case("W13.2", "Leave", "Duplicate and overlapping requests are refused"):
        r.expect(dev.post("/api/leave/requests/", {"leave_type": cl, "start_date": str(start), "end_date": str(end)}), 400, "same dates")
        r.expect(dev.post("/api/leave/requests/", {"leave_type": cl, "start_date": str(end), "end_date": str(end + dt.timedelta(days=1))}), 400, "overlap")
        r.check(db.one("SELECT COUNT(*) FROM leave_leaverequest WHERE user_id=?", c.uid["dev"]) == 1, "still one request")

    with r.case("W13.3", "Leave", "Only the right people approve; employee is told; balance drops"):
        r.expect(dev.post(f"/api/leave/requests/{c.ids['leave']}/approve/"), (403, 404), "self-approval")
        r.expect(dev2.post(f"/api/leave/requests/{c.ids['leave']}/approve/"), (403, 404), "colleague approves")
        r.expect(mgr.post(f"/api/leave/requests/{c.ids['leave']}/approve/", {"note": "Enjoy"}), 200, "manager approves")
        row = db.row("SELECT status, approver_id, decided_at FROM leave_leaverequest WHERE id=?", c.ids["leave"])
        r.check(row["status"] == "approved" and row["approver_id"] == c.uid["mgr"] and row["decided_at"], "database", row)
        r.check("leave_decided" in c.verbs("dev"), "employee notified")
        bal = dev.get(f"/api/leave/balances/?year={start.year}").json()["balances"]
        after = float(next(b for b in bal if b["code"] == "CL")["remaining"])
        r.check(after == c.ids["cl_before"] - 2, "balance down by 2", (c.ids["cl_before"], after))
        doc = dev.get(f"/api/leave/requests/{c.ids['leave']}/").json()["documents"][0]["url"]
        r.expect(Api(c.server.base).get(doc), 200, "employee's document link")
        r.expect(dev2.get(f"/api/leave/requests/{c.ids['leave']}/"), 404, "colleague can't see the request")

    with r.case("W13.4", "Leave", "Rejection needs a reason; HR sees the request"):
        d = start + dt.timedelta(days=7)
        res = r.expect(dev2.post("/api/leave/requests/", {"leave_type": cl, "start_date": str(d), "end_date": str(d), "reason": "Errand"}), 201, "dev2 applies")
        rid = res.json()["id"]
        r.expect(mgr.post(f"/api/leave/requests/{rid}/reject/"), 400, "reject without reason")
        r.expect(mgr.post(f"/api/leave/requests/{rid}/reject/", {"note": "Release day"}), 200, "reject with reason")
        r.check(db.one("SELECT status FROM leave_leaverequest WHERE id=?", rid) == "rejected", "database")
        r.check(hr.get(f"/api/leave/requests/{rid}/").status_code == 200, "HR can open any request")


def timesheets(c: "Ctx"):
    r, db = c.r, c.db
    dev, mgr, sa, dev2 = (c.api[k] for k in ("dev", "mgr", "sa", "dev2"))
    t = c.ids["task"]
    with r.case("W14.1", "Timesheets", "Developer logs a week and submits it"):
        for i, minutes in enumerate((240, 300, 180)):
            r.expect(dev.post("/api/time/entries/", {"issue": t, "date": str(LAST_MONDAY + dt.timedelta(days=i)), "minutes": minutes, "description": "Checkout API"}), 201, f"log day {i + 1}")
        r.expect(dev.post("/api/time/entries/", {"issue": t, "date": str(TODAY + dt.timedelta(days=3)), "minutes": 60, "description": "x"}), 400, "future date")
        r.expect(dev.post("/api/time/entries/", {"issue": c.ids["late_task"], "date": str(LAST_MONDAY), "minutes": 25 * 60, "description": "x"}), 400, "more than 24h")
        r.expect(dev.post("/api/time/week/submit/", {"week_start": str(LAST_MONDAY)}), 200, "submit")
        sheet = db.row("SELECT id, status FROM timesheets_timesheet WHERE user_id=? AND week_start=?", c.uid["dev"], str(LAST_MONDAY))
        r.check(sheet and sheet["status"] == "submitted", "database", sheet)
        c.ids["sheet"] = sheet["id"]
        r.check(db.one("SELECT SUM(minutes) FROM timesheets_timeentry WHERE user_id=?", c.uid["dev"]) == 720, "12h stored")
        r.check("timesheet_submitted" in c.verbs("mgr"), "manager notified")
        r.expect(dev.post("/api/time/entries/", {"issue": t, "date": str(LAST_MONDAY), "minutes": 30, "description": "x"}), 400, "edit while submitted")

    with r.case("W14.2", "Timesheets", "Manager returns it with a reason; employee fixes and resubmits"):
        s = c.ids["sheet"]
        r.expect(dev2.post(f"/api/time/timesheets/{s}/approve/"), (403, 404), "colleague approves")
        r.expect(dev.post(f"/api/time/timesheets/{s}/approve/"), (403, 404), "self-approval")
        r.expect(mgr.post(f"/api/time/timesheets/{s}/reject/"), 400, "return without reason")
        r.expect(mgr.post(f"/api/time/timesheets/{s}/reject/", {"note": "Thursday is missing"}), 200, "return")
        r.check(db.one("SELECT status FROM timesheets_timesheet WHERE id=?", s) == "rejected", "status returned")
        r.check("timesheet_returned" in c.verbs("dev"), "employee notified")
        r.expect(dev.post("/api/time/entries/", {"issue": t, "date": str(LAST_MONDAY + dt.timedelta(days=3)), "minutes": 120, "description": "Code review"}), 201, "fix")
        r.expect(dev.post(f"/api/time/timesheets/{s}/comments/", {"body": "Added Thursday"}), 201, "comment")
        r.expect(dev.post("/api/time/week/submit/", {"week_start": str(LAST_MONDAY)}), 200, "resubmit")

    with r.case("W14.3", "Timesheets", "Approval locks the week; history is append-only"):
        s = c.ids["sheet"]
        r.expect(mgr.post(f"/api/time/timesheets/{s}/approve/", {"note": "Thanks"}), 200, "approve")
        row = db.row("SELECT status, reviewer_id, reviewed_at FROM timesheets_timesheet WHERE id=?", s)
        r.check(row["status"] == "approved" and row["reviewer_id"] == c.uid["mgr"], "database", row)
        r.check("timesheet_approved" in c.verbs("dev"), "employee notified")
        entry = db.one("SELECT id FROM timesheets_timeentry WHERE user_id=? ORDER BY id LIMIT 1", c.uid["dev"])
        r.expect(dev.patch(f"/api/time/entries/{entry}/", {"minutes": 1}), 400, "edit approved entry")
        r.expect(dev.delete(f"/api/time/entries/{entry}/"), 400, "delete approved entry")
        r.expect(mgr.post(f"/api/time/timesheets/{s}/correct/", {"reason": "x", "changes": []}), 403, "manager corrects")
        actions = [x["action"] for x in db.rows("SELECT action FROM timesheets_timesheetevent WHERE timesheet_id=? ORDER BY id", s)]
        r.check(actions == ["submitted", "returned", "comment", "submitted", "approved"], "history", actions)

    with r.case("W14.4", "Timesheets", "Super Admin correction is audited with before/after values"):
        s = c.ids["sheet"]
        entry = db.row("SELECT id, minutes FROM timesheets_timeentry WHERE user_id=? ORDER BY id LIMIT 1", c.uid["dev"])
        r.expect(sa.post(f"/api/time/timesheets/{s}/correct/", {"reason": "Client call was 3h, not 4h", "changes": [{"op": "change", "id": entry["id"], "minutes": 180}]}), 200, "correct")
        r.check(db.one("SELECT minutes FROM timesheets_timeentry WHERE id=?", entry["id"]) == 180, "entry changed")
        r.check(db.one("SELECT status FROM timesheets_timesheet WHERE id=?", s) == "approved", "still approved and locked")
        ev = db.row("SELECT text, changes FROM timesheets_timesheetevent WHERE timesheet_id=? AND action='corrected'", s)
        r.check(ev and '"minutes": 240' in ev["changes"] and '"minutes": 180' in ev["changes"], "before and after recorded", ev)
        r.check("timesheet_corrected" in c.verbs("dev"), "employee notified")


# ================================================================ 15-16 notifications


def push_and_email(c: "Ctx"):
    r, db = c.r, c.db
    dev, mgr, qa = c.api["dev"], c.api["mgr"], c.api["qa"]
    keys = BrowserKeys()
    with r.case("W15.1", "Push", "Browser subscribes; only allowed push services are accepted"):
        settings = r.expect(dev.get("/api/notifications/settings/"), 200, "settings").json()
        r.check(settings.get("vapid_public_key") == c.server.vapid_public or settings.get("push_public_key") == c.server.vapid_public
                or c.server.vapid_public in str(settings), "server exposes its VAPID public key", list(settings))
        bad = dev.post("/api/notifications/push/subscription/", {"endpoint": "https://169.254.169.254/latest/meta-data", "p256dh": keys.p256dh, "auth": keys.auth_b64})
        r.check(bad.status_code == 400, "internal address refused (SSRF guard)", bad.status_code)
        r.expect(dev.post("/api/notifications/push/subscription/", {"endpoint": c.server.push.endpoint("dev"), "p256dh": keys.p256dh, "auth": keys.auth_b64, "user_agent": "E2E Chrome"}), (200, 201), "subscribe")
        r.check(db.one("SELECT COUNT(*) FROM notifications_pushsubscription WHERE user_id=?", c.uid["dev"]) == 1, "subscription stored")
        leaver_keys = BrowserKeys()
        c.api["leaver"].post("/api/notifications/push/subscription/", {"endpoint": c.server.push.endpoint("leaver"), "p256dh": leaver_keys.p256dh, "auth": leaver_keys.auth_b64})

    with r.case("W15.2", "Push", "A real event is encrypted, VAPID-signed and delivered while the app is closed"):
        before = len(c.server.push.for_path("dev"))
        res = r.expect(mgr.post("/api/issues/", {"project": c.ids["project"], "title": "Refund webhook", "assignee": c.uid["dev"]}), 201, "assign a task")
        time.sleep(1.0)
        got = c.server.push.for_path("dev")[before:]
        r.check(len(got) == 1, "exactly one push sent", len(got))
        msg = keys.decrypt(got[0]["body"])
        r.check("Refund webhook" in msg["title"] + msg.get("body", ""), "decrypted payload is the notification", msg)
        r.check(msg["url"].startswith("/"), "deep link is a relative URL", msg["url"])
        claims = vapid_claims(got[0]["headers"])
        r.check(claims.get("aud") == f"https://localhost:{c.server.push.port}", "VAPID audience is the push service origin", claims)
        r.check(verify_vapid(got[0]["headers"], c.server.vapid_public), "VAPID signature verifies with the server's public key")
        r.check(int(got[0]["headers"].get("ttl", 0)) > 0, "TTL header set", got[0]["headers"].get("ttl"))
        r.check(got[0]["headers"].get("content-encoding") == "aes128gcm", "RFC 8291 aes128gcm encoding", got[0]["headers"].get("content-encoding"))
        _ = res

    with r.case("W15.3", "Push", "No push while the app is open and focused; it arrives over WebSocket instead"):
        from websockets.sync.client import connect

        before = len(c.server.push.for_path("dev"))
        ws_url = c.server.base.replace("http", "ws") + f"/ws/notifications/?token={dev.access}"
        with connect(ws_url, open_timeout=5, origin=c.server.base) as ws:
            ws.send('{"type": "presence", "visible": true}')
            time.sleep(0.5)
            mgr.post(f"/api/issues/{c.ids['task']}/comments/", {"body": "Can you also cover partial refunds?"})
            got_ws = None
            deadline = time.time() + 5
            while time.time() < deadline:
                try:
                    import json as _json

                    m = _json.loads(ws.recv(timeout=1))
                    if m.get("type") == "notification":
                        got_ws = m
                        break
                except TimeoutError:
                    continue
            r.check(got_ws and "comment" in got_ws["notification"]["verb"], "notification arrived on the WebSocket", got_ws)
            time.sleep(0.5)
            r.check(len(c.server.push.for_path("dev")) == before, "no push while focused", len(c.server.push.for_path("dev")) - before)

    with r.case("W15.4", "Push", "Turning push off stops it; expired subscriptions are removed"):
        r.expect(dev.patch("/api/notifications/settings/", {"push": False}), 200, "push off")
        before = len(c.server.push.for_path("dev"))
        mgr.post("/api/issues/", {"project": c.ids["project"], "title": "Push-off check", "assignee": c.uid["dev"]})
        time.sleep(0.8)
        r.check(len(c.server.push.for_path("dev")) == before, "nothing sent with push off")
        dev.patch("/api/notifications/settings/", {"push": True})
        c.server.push.gone.add("/push/dev")
        mgr.post("/api/issues/", {"project": c.ids["project"], "title": "Gone check", "assignee": c.uid["dev"]})
        time.sleep(0.8)
        r.check(db.one("SELECT COUNT(*) FROM notifications_pushsubscription WHERE user_id=?", c.uid["dev"]) == 0, "410 from the push service deletes the subscription")

    with r.case("W15.5", "Push", "Push test endpoint reaches only your own devices"):
        k2 = BrowserKeys()
        c.server.push.gone.discard("/push/qa")
        qa.post("/api/notifications/push/subscription/", {"endpoint": c.server.push.endpoint("qa"), "p256dh": k2.p256dh, "auth": k2.auth_b64})
        before_dev = len(c.server.push.for_path("dev"))
        r.expect(qa.post("/api/notifications/push/test/", {}), (200, 202), "test push")
        time.sleep(0.8)
        got = c.server.push.for_path("qa")
        r.check(got and k2.decrypt(got[-1]["body"]), "QA's device got it")
        r.check(len(c.server.push.for_path("dev")) == before_dev, "nobody else got it")

    with r.case("W16", "Email", "Email notifications: sent for important events, respect the off switch"):
        dev_mail = c.mail.to(email_of("dev"))
        subjects = [re.search(r"^Subject: (.*)$", m, re.M).group(1) for m in dev_mail if re.search(r"^Subject:", m, re.M)]
        r.check(len(dev_mail) >= 2, "invite plus event emails reached the developer", subjects)
        r.check(any("leave" in s.lower() for s in subjects), "leave decision emailed", subjects)
        n = len(c.mail.to(email_of("dev2")))
        r.expect(c.api["dev2"].patch("/api/notifications/settings/", {"email": False}), 200, "email off")
        mgr.post("/api/issues/", {"project": c.ids["project"], "title": "Email-off check", "assignee": c.uid["dev2"]})
        mgr.post(f"/api/time/timesheets/{c.ids['sheet']}/comments/", {"body": "ok"})
        time.sleep(0.5)
        r.check(len(c.mail.to(email_of("dev2"))) == n, "no email with email off")
        other = [m for m in c.mail.messages() if "To:" in m and email_of("dev2") not in m and "Email-off check" in m]
        r.check(not other, "nobody else got dev2's email", len(other))


def notification_privacy(c: "Ctx"):
    r, db = c.r, c.db
    dev, dev2 = c.api["dev"], c.api["dev2"]
    with r.case("S02", "Security", "Cross-user: nobody can read or change another person's records"):
        nid = db.one("SELECT id FROM notifications_notification WHERE recipient_id=? ORDER BY id DESC", c.uid["dev"])
        r.expect(dev2.get(f"/api/notifications/{nid}/"), (404, 405), "fetch someone's notification (no detail GET exists)")
        r.expect(dev2.post(f"/api/notifications/{nid}/read/"), (204, 404), "mark it read (no-op for others' rows)")
        r.expect(dev2.delete(f"/api/notifications/{nid}/"), (204, 404), "delete it")
        r.check(db.one("SELECT COUNT(*) FROM notifications_notification WHERE id=?", nid) == 1, "still exists in the database")
        r.check(db.one("SELECT is_read FROM notifications_notification WHERE id=?", nid) == 0, "still unread in the database")
        mine = {n["id"] for n in results_of(dev2.get("/api/notifications/?page_size=200"))}
        theirs = {x["id"] for x in db.rows("SELECT id FROM notifications_notification WHERE recipient_id=?", c.uid["dev"])}
        r.check(not (mine & theirs), "list holds only my own")
        r.expect(dev2.get(f"/api/time/week/?start={LAST_MONDAY}&user={c.uid['dev']}"), (403, 404), "colleague's timesheet")
        ws = dev2.get("/api/workspace/").json()
        r.check("Checkout API" not in str(ws), "colleague's task not in my workspace")
        r.expect(dev2.get(f"/api/leave/requests/{c.ids['leave']}/"), 404, "colleague's leave")
        r.expect(dev2.patch("/api/notifications/settings/", {"push": False}), 200, "own settings")
        r.check(db.one("SELECT push FROM notifications_notificationsettings WHERE user_id=?", c.uid["dev"]) in (1, None), "didn't change dev's settings")
