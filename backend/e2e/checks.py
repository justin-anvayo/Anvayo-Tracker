"""Security, role matrix, dashboard calculations and reports: all over HTTP, cross-checked against SQL."""
import base64
import csv
import datetime as dt
import hashlib
import hmac
import io
import json
import time
import uuid

from flows import LAST_MONDAY, PASSWORD, TODAY, email_of
from harness import Api, results_of

ROLES = ["sa", "hr", "pa", "mgr", "qa", "dev", "viewer"]


def _b64(d: bytes) -> str:
    return base64.urlsafe_b64encode(d).rstrip(b"=").decode()


def jwt(payload: dict, secret: str, alg="HS256") -> str:
    head = _b64(json.dumps({"alg": alg, "typ": "JWT"}).encode())
    body = _b64(json.dumps(payload).encode())
    if alg == "none":
        return f"{head}.{body}."
    sig = hmac.new(secret.encode(), f"{head}.{body}".encode(), hashlib.sha256).digest()
    return f"{head}.{body}.{_b64(sig)}"


def decode(token: str) -> dict:
    p = token.split(".")[1]
    return json.loads(base64.urlsafe_b64decode(p + "=" * (-len(p) % 4)))


# ================================================================ authentication


def authentication(c):
    r = c.r
    anon = Api(c.server.base)
    with r.case("S01", "Security", "Every API endpoint rejects anonymous requests"):
        paths = [
            "/api/auth/me/", "/api/dashboard/", "/api/workspace/", "/api/workload/", "/api/people/", "/api/employees/",
            f"/api/employees/{c.emp['dev']}/", "/api/employees/export/", "/api/employees/overview/", "/api/departments/",
            "/api/projects/", f"/api/projects/{c.ids['project']}/", "/api/issues/", f"/api/issues/{c.ids['task']}/",
            f"/api/issues/{c.ids['bug']}/attachments/", "/api/bugs/", "/api/bugs/dashboard/", "/api/bugs/report/",
            "/api/time/entries/", "/api/time/timesheets/", "/api/time/week/", "/api/time/team/", "/api/leave/requests/",
            "/api/leave/balances/", "/api/leave/policy/", "/api/leave/types/", "/api/leave/who-is-off/", "/api/notifications/",
            "/api/notifications/unread-count/", "/api/notifications/settings/", "/api/notifications/preferences/",
            "/api/reports/", "/api/reports/overview/", "/api/reports/time/", "/api/reports/employees/?export=csv",
            "/api/calendar/events/", "/api/calendar/feed/",
        ]
        bad = [(p, s) for p in paths if (s := anon.get(p).status_code) != 401]
        r.check(not bad, f"all {len(paths)} endpoints answer 401", bad)
        writes = [("post", "/api/projects/"), ("post", "/api/issues/"), ("post", "/api/employees/"), ("post", "/api/leave/requests/"),
                  ("post", "/api/time/entries/"), ("post", "/api/notifications/announce/"), ("patch", f"/api/issues/{c.ids['task']}/")]
        bad = [(m, p, s) for m, p in writes if (s := getattr(anon, m)(p, {}).status_code) != 401]
        r.check(not bad, "anonymous writes answer 401", bad)

    dev = c.api["dev"]
    with r.case("S06", "Security", "JWT: expiry, tampering, 'none' algorithm and token-type confusion"):
        claims = decode(dev.access)
        r.check(claims["exp"] - claims["iat"] == 3600, "access token lives 60 minutes", claims["exp"] - claims["iat"])
        r.check(decode(dev.refresh)["exp"] - decode(dev.refresh)["iat"] == 7 * 86400, "refresh token lives 7 days")
        now = int(time.time())
        expired = jwt({**claims, "iat": now - 7200, "exp": now - 3600, "jti": uuid.uuid4().hex}, c.server.secret)
        r.expect(anon.get("/api/auth/me/", token=expired), 401, "expired token (validly signed)")
        r.expect(anon.get("/api/auth/me/", token=jwt({**claims, "exp": now + 3600}, "wrong-secret")), 401, "wrong signing key")
        forged = jwt({**claims, "user_id": c.uid["sa"]}, "x")
        r.expect(anon.get("/api/auth/me/", token=forged), 401, "user_id swapped without the key")
        r.expect(anon.get("/api/auth/me/", token=jwt({**claims, "user_id": c.uid["sa"]}, "", alg="none")), 401, "alg=none")
        r.expect(anon.get("/api/auth/me/", token=dev.refresh), 401, "refresh token used as access token")
        r.expect(anon.get("/api/auth/me/", token="not.a.jwt"), 401, "garbage")
        ok = anon.post("/api/auth/refresh/", {"refresh": dev.refresh})
        r.expect(ok, 200, "refresh gives a new access token")
        r.expect(anon.get("/api/auth/me/", token=ok.json()["access"]), 200, "new access token works")
        r.expect(anon.post("/api/auth/login/", {"email": email_of("dev"), "password": "wrong"}), 401, "wrong password")
        r.expect(anon.post("/api/auth/login/", {"email": "nobody@example.com", "password": "wrong"}), 401, "unknown email")

    with r.case("S06c", "Security", "Logout revokes the refresh token on the server (other devices stay signed in)"):
        laptop, phone = Api(c.server.base), Api(c.server.base)
        r.expect(laptop.login(email_of("dev2"), PASSWORD), 200, "sign in on laptop")
        r.expect(phone.login(email_of("dev2"), PASSWORD), 200, "sign in on phone")
        r.expect(anon.post("/api/auth/logout/", {"refresh": laptop.refresh}), 204, "laptop signs out")
        res = r.expect(anon.post("/api/auth/refresh/", {"refresh": laptop.refresh}), 401, "laptop's old refresh token")
        r.check("access" not in res.json(), "no new access token issued")
        jti = json.loads(base64.urlsafe_b64decode(laptop.refresh.split(".")[1] + "==")).get("jti")
        r.check(c.db.one("SELECT COUNT(*) FROM token_blacklist_blacklistedtoken b JOIN token_blacklist_outstandingtoken o "
                         "ON o.id = b.token_id WHERE o.jti = ?", jti) == 1, "database: token is on the blacklist")
        r.expect(anon.post("/api/auth/refresh/", {"refresh": phone.refresh}), 200, "phone still refreshes")
        r.expect(anon.post("/api/auth/logout/", {"refresh": laptop.refresh}), 204, "signing out twice is harmless")

    with r.case("S06b", "Security", "Login is protected against password guessing"):
        target = email_of("viewer")
        codes = [anon.post("/api/auth/login/", {"email": target, "password": f"guess-{i}"}).status_code for i in range(25)]
        limited = 429 in codes
        if not limited:
            r.finding("high", "No rate limit on login", "25 wrong passwords in a row for one account were all answered 401 with no lockout or "
                      "throttle, so passwords can be guessed at full speed.")
        r.check(limited, "repeated wrong passwords get throttled (429)", sorted(set(codes)))


# ================================================================ role matrix over HTTP


def role_matrix(c):
    r = c.r
    p, task = c.ids["project"], c.ids["late_task"]
    other_leave = c.ids["leave_for_matrix"]
    actions = [
        # (label, method, path, body, roles that must be allowed, allowed codes)
        ("Register an employee", "post", "/api/employees/", lambda k: {"first_name": "M", "last_name": k, "email": f"e2e.matrix.{k}@example.com", "role": "developer",
                                                                          "department": c.ids["dept:Engineering"], "designation": "x", "join_date": "2026-02-02"}, {"sa", "hr"}, (201,)),
        ("Create a department", "post", "/api/departments/", lambda k: {"name": f"Matrix {k}"}, {"sa", "hr"}, (201,)),
        ("Create a project", "post", "/api/projects/", lambda k: {"key": f"M{k[:3].upper()}", "name": f"Matrix {k}"}, {"sa", "pa"}, (201,)),
        ("Create an issue in SHOP", "post", "/api/issues/", lambda k: {"project": p, "title": f"matrix {k}"}, {"sa", "pa", "mgr", "qa", "dev"}, (201,)),
        ("Edit someone else's issue", "patch", f"/api/issues/{task}/", lambda k: {"priority": 4}, {"sa", "pa", "mgr", "qa"}, (200,)),
        ("Log time", "post", "/api/time/entries/", lambda k: {"date": str(TODAY), "minutes": 15, "description": f"matrix {k}"}, {"sa", "hr", "pa", "mgr", "qa", "dev"}, (201,)),
        ("Approve a non-report's leave", "post", f"/api/leave/requests/{other_leave}/approve/", lambda k: {"note": "matrix"}, {"sa", "hr"}, (200,)),
        ("Change leave policy", "patch", "/api/leave/policy/", lambda k: {"backdate_days": 7}, {"sa", "hr"}, (200,)),
        ("Send an announcement", "post", "/api/notifications/announce/", lambda k: {"title": f"matrix {k}"}, {"sa", "hr"}, (200, 201)),
        ("Open the company overview", "get", "/api/reports/overview/", None, {"sa", "hr"}, (200,)),
        ("Open the employee report", "get", "/api/reports/employees/", None, {"sa", "hr", "mgr"}, (200,)),
        ("Open the project report", "get", "/api/reports/projects/", None, {"sa", "pa", "mgr"}, (200,)),
        ("Open the QA report", "get", "/api/reports/qa/", None, {"sa", "pa", "mgr", "qa"}, (200,)),
        ("Open the working-hours report", "get", "/api/reports/time/", None, {"sa", "hr", "pa", "mgr", "qa", "dev"}, (200,)),
        ("Export employees CSV", "get", "/api/employees/export/", None, {"sa", "hr"}, (200,)),
        ("Open workload", "get", "/api/workload/", None, {"sa", "pa", "mgr"}, (200,)),
    ]
    with r.case("S07", "Security", f"Role permissions enforced for all 7 roles × {len(actions)} actions"):
        wrong = []
        table = {}
        for label, method, path, body, allowed, ok_codes in actions:
            row = {}
            for k in ROLES:
                api = c.api[k]
                res = api.get(path) if method == "get" else getattr(api, method)(path, body(k) if body else None)
                row[k] = res.status_code
                if k in allowed:
                    # Approving: once the first allowed role has decided, the rest get "already decided" (400).
                    ok = res.status_code in ok_codes or (label.startswith("Approve") and res.status_code == 400)
                else:
                    ok = res.status_code in (400, 403, 404)  # 400 only where the refusal is "not a member"
                if not ok:
                    wrong.append(f"{label}: {k} got {res.status_code} (should be {'allowed' if k in allowed else 'denied'})")
            table[label] = row
        c.ids["role_table"] = table
        r.check(not wrong, f"{len(actions) * len(ROLES)} role/action combinations behave as specified", wrong)
        # Refusals must not have written anything.
        db = c.db
        r.check(db.one("SELECT COUNT(*) FROM accounts_user WHERE email LIKE 'e2e.matrix.%'") == 2, "only SA and HR registered someone")
        r.check(db.one("SELECT COUNT(*) FROM employees_department WHERE name LIKE 'Matrix %'") == 2, "only SA and HR created a department")
        r.check(db.one("SELECT COUNT(*) FROM projects_project WHERE name LIKE 'Matrix %'") == 2, "only SA and PA created a project")
        made = {x["title"] for x in db.rows("SELECT title FROM projects_issue WHERE title LIKE 'matrix %'")}
        r.check(made == {"matrix sa", "matrix pa", "matrix mgr", "matrix qa", "matrix dev"}, "issues only from allowed roles", made)

    with r.case("S07b", "Security", "Viewer is read-only everywhere"):
        v = c.api["viewer"]
        for method, path, body in [("post", "/api/issues/", {"project": p, "title": "x"}), ("post", f"/api/issues/{c.ids['task']}/comments/", {"body": "x"}),
                                   ("post", "/api/time/entries/", {"project": p, "date": str(TODAY), "minutes": 5, "description": "x"}),
                                   ("post", "/api/bugs/", {"project": p, "title": "x", "steps_to_reproduce": "x", "actual_result": "x"}),
                                   ("patch", f"/api/issues/{c.ids['task']}/", {"title": "x"})]:
            res = getattr(v, method)(path, body)
            r.check(res.status_code in (400, 403), f"viewer {method.upper()} {path}", res.status_code)
        r.expect(v.get(f"/api/issues/{c.ids['task']}/"), 200, "viewer can read issues in their project")


# ================================================================ dashboards


def dashboards(c):
    r, db = c.r, c.db
    sa = c.api["sa"]
    with r.case("W17.1", "Dashboard", "Main dashboard totals equal the database"):
        d = r.expect(sa.get("/api/dashboard/"), 200, "dashboard").json()["totals"]
        q = "FROM projects_issue i JOIN projects_project p ON p.id=i.project_id WHERE p.is_archived=0"
        t = q + " AND i.type != 'bug'"  # headline counts are tasks; bugs are counted on their own
        sql = {
            "total": db.one(f"SELECT COUNT(*) {t}"),
            "open": db.one(f"SELECT COUNT(*) {t} AND i.status NOT IN ('done','cancelled')"),
            "done": db.one(f"SELECT COUNT(*) {t} AND i.status='done'"),
            "overdue": db.one(f"SELECT COUNT(*) {t} AND i.status NOT IN ('done','cancelled') AND i.due_date < ?", str(TODAY)),
            "bugs_open": db.one(f"SELECT COUNT(*) {q} AND i.type='bug' AND i.status NOT IN ('done','cancelled')"),
            "employees": db.one("SELECT COUNT(*) FROM employees_employee WHERE status != 'resigned'"),
            "unread": db.one("SELECT COUNT(*) FROM notifications_notification WHERE recipient_id=? AND is_read=0", c.uid["sa"]),
        }
        diff = {k: (d[k], v) for k, v in sql.items() if d[k] != v}
        r.check(not diff, "dashboard = SQL for " + ", ".join(sql), diff)

    with r.case("W17.2", "Dashboard", "Company overview numbers equal the database"):
        o = r.expect(sa.get("/api/reports/overview/?days=30"), 200, "overview").json()
        tasks = "FROM projects_issue i JOIN projects_project p ON p.id=i.project_id WHERE p.is_archived=0 AND i.type NOT IN ('bug','epic')"
        bugs = "FROM projects_bug b JOIN projects_issue i ON i.id=b.issue_id JOIN projects_project p ON p.id=i.project_id WHERE p.is_archived=0"
        sql = {
            ("employees", "total"): db.one("SELECT COUNT(*) FROM employees_employee WHERE status != 'resigned'"),
            ("employees", "active"): db.one("SELECT COUNT(*) FROM employees_employee WHERE status='active'"),
            ("tasks", "total"): db.one(f"SELECT COUNT(*) {tasks}"),
            ("tasks", "in_progress"): db.one(f"SELECT COUNT(*) {tasks} AND i.status='in_progress'"),
            ("tasks", "in_review"): db.one(f"SELECT COUNT(*) {tasks} AND i.status='in_review'"),
            ("tasks", "completed"): db.one(f"SELECT COUNT(*) {tasks} AND i.status='done'"),
            ("tasks", "overdue"): db.one(f"SELECT COUNT(*) {tasks} AND i.status NOT IN ('done','cancelled') AND i.due_date < ?", str(TODAY)),
            ("qa", "total"): db.one(f"SELECT COUNT(*) {bugs}"),
            ("qa", "critical"): db.one(f"SELECT COUNT(*) {bugs} AND b.severity='critical' AND b.status IN ('open','assigned','in_progress','reopened','fixed','under_qa')"),
            ("qa", "reopened"): db.one(f"SELECT COUNT(*) {bugs} AND b.status='reopened'"),
            ("qa", "closed"): db.one(f"SELECT COUNT(*) {bugs} AND b.status='verified'"),
            ("leave_time", "leave_pending"): db.one("SELECT COUNT(*) FROM leave_leaverequest WHERE status='pending'"),
            ("leave_time", "timesheets_pending"): db.one("SELECT COUNT(*) FROM timesheets_timesheet WHERE status='submitted'"),
            ("projects", "active"): db.one("SELECT COUNT(*) FROM projects_project WHERE is_archived=0 AND status='active'"),
        }
        diff = {f"{a}.{b}": (o[a][b], v) for (a, b), v in sql.items() if o[a][b] != v}
        r.check(not diff, f"{len(sql)} overview numbers = SQL", diff)
        late = db.one(f"SELECT COUNT(*) {tasks} AND i.status NOT IN ('done','cancelled') AND i.due_date < ?", str(TODAY))
        r.check(late >= 1, "the scenario really has an overdue task to count", late)

    with r.case("W17.3", "Dashboard", "Developer workspace counts only their own work"):
        t = r.expect(c.api["dev"].get("/api/workspace/"), 200, "workspace").json()["tasks"]
        q = "FROM projects_issue WHERE assignee_id=? AND type!='bug'"
        sql = {
            "total": db.one(f"SELECT COUNT(*) {q}", c.uid["dev"]),
            "pending": db.one(f"SELECT COUNT(*) {q} AND status IN ('backlog','todo')", c.uid["dev"]),
            "in_progress": db.one(f"SELECT COUNT(*) {q} AND status IN ('in_progress','in_review')", c.uid["dev"]),
            "completed": db.one(f"SELECT COUNT(*) {q} AND status='done'", c.uid["dev"]),
        }
        diff = {k: (t[k], v) for k, v in sql.items() if t[k] != v}
        r.check(not diff, "workspace task counts = SQL for this developer only", diff)
        r.check(sql["total"] < db.one("SELECT COUNT(*) FROM projects_issue WHERE type!='bug'"), "others' tasks exist and are not counted")


# ================================================================ reports and CSV


def reports(c):
    r, db = c.r, c.db
    expected = {
        "sa": ["employees", "joiners_leavers", "departments", "tasks", "workload", "qa", "bugs", "projects", "time", "leave"],
        "hr": ["employees", "joiners_leavers", "departments", "time", "leave"],
        "pa": ["tasks", "workload", "qa", "bugs", "projects", "time"],
        "mgr": ["employees", "tasks", "workload", "qa", "bugs", "projects", "time", "leave"],
        "qa": ["qa", "bugs", "time"],
        "dev": ["time"],
        "viewer": [],
    }
    with r.case("W18.1", "Reports", "Each role sees exactly its reports; every report and CSV works"):
        wrong, broken = [], []
        for k in ROLES:
            got = c.api[k].get("/api/reports/").json()["reports"]
            if got != expected[k]:
                wrong.append((k, got))
            for name in expected[k]:
                res = c.api[k].get(f"/api/reports/{name}/", params={"from": str(TODAY.replace(month=1, day=1)), "to": str(TODAY)})
                if res.status_code != 200:
                    broken.append((k, name, res.status_code))
                    continue
                data = res.json()
                csv_res = c.api[k].get(f"/api/reports/{name}/", params={"from": str(TODAY.replace(month=1, day=1)), "to": str(TODAY), "export": "csv"})
                rows = list(csv.reader(io.StringIO(csv_res.content.decode("utf-8-sig"))))
                if csv_res.status_code != 200 or len(rows) - 1 != len(data["rows"]) or rows[0][0] != data["columns"][0]["label"].replace(" (h)", ""):
                    broken.append((k, name, "csv", csv_res.status_code, len(rows) - 1, len(data["rows"])))
            for name in set(expected["sa"]) - set(expected[k]):
                if c.api[k].get(f"/api/reports/{name}/").status_code != 403:
                    broken.append((k, name, "should be 403"))
        r.check(not wrong, "report lists per role", wrong)
        r.check(not broken, "every allowed report + CSV export, every other one 403", broken)

    with r.case("W18.2", "Reports", "Report numbers equal the database"):
        sa = c.api["sa"]
        rng = {"from": str(TODAY - dt.timedelta(days=29)), "to": str(TODAY)}
        t = {x["label"]: x["value"] for x in sa.get("/api/reports/tasks/", params=rng).json()["summary"]}
        done = db.one("SELECT COUNT(*) FROM projects_issue i JOIN projects_project p ON p.id=i.project_id WHERE p.is_archived=0 AND i.type NOT IN ('bug','epic') AND i.status='done'")
        r.check(t["Completed"] == done, "tasks completed", (t["Completed"], done))
        time_rows = sa.get("/api/reports/time/", params={"from": str(LAST_MONDAY), "to": str(TODAY)}).json()
        logged = {x["label"]: x["value"] for x in time_rows["summary"]}["Hours logged"]
        sql = db.one("SELECT SUM(minutes) FROM timesheets_timeentry WHERE date BETWEEN ? AND ?", str(LAST_MONDAY), str(TODAY))
        r.check(logged == sql, "minutes logged", (logged, sql))
        dev_row = next(x for x in time_rows["rows"] if x["name"].startswith("Dev "))
        r.check(dev_row["approved"] == 1, "developer's approved week counted", dev_row)
        b = {x["label"]: x["value"] for x in sa.get("/api/reports/bugs/", params=rng).json()["summary"]}
        r.check(b["Reported"] == db.one("SELECT COUNT(*) FROM projects_bug WHERE reported_on BETWEEN ? AND ?", rng["from"], rng["to"]), "bugs reported", b)
        r.check(b["Closed (verified)"] == db.one("SELECT COUNT(*) FROM projects_bug WHERE status='verified'"), "bugs closed", b)

    with r.case("W18.3", "Reports", "Reports respect scope: filters can't reach outside it"):
        dev = c.api["dev"]
        rows = dev.get("/api/reports/time/", params={"group": "entry", "from": str(LAST_MONDAY), "to": str(TODAY)}).json()["rows"]
        r.check(rows and all(x["name"].startswith("Dev ") for x in rows), "developer sees only own entries", {x["name"] for x in rows})
        r.check(dev.get("/api/reports/time/", params={"user": c.uid["mgr"]}).json()["rows"] == [], "asking for the manager returns nothing")
        mgr_emps = [x["name"] for x in c.api["mgr"].get("/api/reports/employees/").json()["rows"]]
        reports_of_mgr = [x["n"] for x in db.rows("SELECT u.first_name || ' ' || u.last_name AS n FROM employees_employee e JOIN accounts_user u ON u.id=e.user_id "
                                                  "WHERE e.manager_id=? AND e.status != 'resigned'", c.emp["mgr"])]
        r.check(sorted(mgr_emps) == sorted(reports_of_mgr), "manager's employee report = their direct reports", (mgr_emps, reports_of_mgr))
        csv_text = c.api["sa"].get("/api/reports/tasks/", params={"show": "open", "export": "csv"}).content.decode("utf-8-sig")
        r.check("\n=" not in csv_text and ",=" not in csv_text, "no cell starts with '=' (formula injection)")
