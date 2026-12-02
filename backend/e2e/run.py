"""
Run the end-to-end suite:  e2e-venv/bin/python backend/e2e/run.py [--keep]
Builds an isolated server, runs every workflow and security check, writes results to backend/e2e/results/.
"""
import datetime as dt
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))

import checks  # noqa: E402
import flows  # noqa: E402
from harness import Db, Results, Server  # noqa: E402

OUT = Path(__file__).parent / "results"


def main():
    keep = "--keep" in sys.argv
    results = Results()
    server = Server()
    started = time.time()
    print(f"Isolated server: {server.base}  data: {server.dir}", flush=True)
    try:
        server.start()
        ctx = flows.Ctx(server, results)
        ctx.db = Db(server.db_path)
        steps = [
            ("Onboarding", flows.onboarding), ("Profile updates", flows.profile_updates),
            ("Projects and tasks", flows.projects_and_tasks), ("Bugs, uploads, attachments", flows.bugs),
            ("Leave", flows.leave), ("Timesheets", flows.timesheets), ("Push and email", flows.push_and_email),
            ("Cross-user privacy", flows.notification_privacy), ("Role matrix", prepare_matrix),
            ("Dashboards", checks.dashboards), ("Reports", checks.reports), ("Offboarding", flows.offboarding),
            ("Authentication and JWT", checks.authentication),
        ]
        for title, fn in steps:
            print(f"\n{title}", flush=True)
            try:
                fn(ctx)
            except Exception as e:  # noqa: BLE001 - keep going: later suites still tell us something
                with results.case(f"SETUP-{title}", title, f"{title} could not run"):
                    raise e
    finally:
        log_tail = server.log.read_text()[-4000:] if server.log.exists() else ""
        server.stop(keep=keep)
    write(results, started, server, log_tail)
    failed = [c for c in results.cases if c["status"] != "PASS"]
    print(f"\n{len(results.cases) - len(failed)}/{len(results.cases)} passed in {time.time() - started:.0f}s")
    return 1 if failed else 0


def prepare_matrix(ctx):
    # A pending request from someone with no manager: only HR and Super Admins may decide it.
    cl = ctx.db.one("SELECT id FROM leave_leavetype WHERE code='CL'")
    d = flows.TODAY + dt.timedelta(days=30)
    d += dt.timedelta(days=(7 - d.weekday()) % 7)
    res = ctx.api["outsider"].post("/api/leave/requests/", {"leave_type": cl, "start_date": str(d), "end_date": str(d), "reason": "Matrix"})
    ctx.ids["leave_for_matrix"] = res.json()["id"]
    checks.role_matrix(ctx)


def write(results, started, server, log_tail):
    OUT.mkdir(exist_ok=True)
    stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
    data = {"started": dt.datetime.fromtimestamp(started).isoformat(timespec="seconds"), "seconds": round(time.time() - started),
            "cases": results.cases, "findings": results.findings, "server_log_tail": log_tail}
    (OUT / f"e2e-{stamp}.json").write_text(json.dumps(data, indent=2, default=str))
    (OUT / "latest.json").write_text(json.dumps(data, indent=2, default=str))


if __name__ == "__main__":
    sys.exit(main())
