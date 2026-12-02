# Anvayo Tracker

Internal project tracker with employee management and real-time notifications.
Django + Channels + Celery backend, React + TypeScript frontend.

**Phase 1 (done):** login (JWT), employee registration with email invite, departments,
roles, offboarding, live notifications (bell, toasts, sound, browser push, email), HR announcements,
notification preferences, Django Admin.

**Phase 2 (done):** modern UI redesign, dashboard (counts, charts, workload, activity), projects,
issues (task / bug / story / epic), Kanban boards with drag and drop, issue detail with comments
and history, issue notifications (assigned, commented, status changed). Press **C** anywhere to create an issue.

**Phase 3 (done):** time tracking (log hours, weekly timesheets with manager approval),
leave (balances, requests, approvals, who's off, holidays, leave types), reports (delivery,
time, leave, people with CSV export), dark mode.

**Employee management:** automatic employee IDs, full profiles (employment type, skills,
experience, emergency contact, projects, reports), self-service profile completion, employment
history (every transfer, promotion, manager, role and status change with an effective date),
resignation → notice → offboarding with hand-over of reports and issues, HR overview (headcount,
on leave today, joiners, leavers, departments, roles, missing managers, anniversaries) and a
directory with filters, sorting, pagination and CSV export. Records are never deleted.

**Projects and tasks:** project status, priority, start and expected completion dates and progress;
modules per project; tasks with start/due dates, estimates vs actual hours (from time logs),
collaborators, subtasks, checklists, dependencies ("waits on", with loop detection), related links,
attachments and full history. Seven statuses (Backlog → Completed / Cancelled); each project can
switch columns off and restrict which moves are allowed. Issues as a list, Kanban board or calendar,
scoped to My issues, Team or All. A Workload page shows open, overdue and completed work per person
and estimated vs actual hours. Due-tomorrow and overdue reminders run daily
(`python manage.py send_due_reminders`, or Celery beat).

**Developer workspace:** `/workspace` is where developers land after login. Cards for assigned,
pending, in-progress, completed, overdue and due-this-week tasks, assigned bugs and bugs awaiting QA,
each opening the filtered list. My tasks shows who assigned each task, with inline status changes
limited by the project workflow, hour logging, quick comments and "Submit work", which posts a summary
and moves the task to In review, or to Completed when the workflow has no review step. My bugs expands
inline to the full fix flow: evidence, reproduction, investigation notes, fix details and sending to QA.
It also has my leave, my timesheets (with hours by task, billable vs non-billable, and past decisions
with the reviewer's note) and notifications filtered by kind. Everything comes from the caller's own
records only (`/api/workspace/`).

**QA and bugs:** bug registration with a BUG-001 style ID, steps / expected / actual result,
severity, environment, platform, browser, device and OS, a developer and a QA engineer, and evidence
(screenshots, recordings, logs) kept in private storage behind signed, expiring links. A 10-step
lifecycle (Open → Assigned → In Progress → Fixed – Ready for QA → Under QA Testing → Verified – Closed,
plus Reopened, Rejected, Duplicate, Cannot Reproduce) checked on the server: developers can't verify
their own work. QA and developer dashboards, and bug reports by developer, QA, project and module
(resolution time, reopens, critical and overdue bugs, weekly trend).

**Leave and timesheets:** HR and Super Admins configure leave types (quota, carry-forward cap,
half days, calendar or working days, reason required, document required over N days, minimum
notice, maximum length), the holiday calendar and the company weekend, half-day, backdating and
escalation rules (Leave → Policy). Employees see balances with carry-forward, apply for a full or
half day (morning/afternoon) with documents, and get a live check before sending: days counted,
overlaps and duplicates (refused), and rule breaks (allowed, but only HR can approve, with a reason).
Requests go to the manager, or to HR and Super Admins when there is no manager, the manager is
away, or it waits too long. Every decision and cancellation notifies the other side.
Timesheets show days off and expected hours; managers approve or return with a reason and comment
on the week; approved weeks are locked; Super Admins can reopen or correct them, recorded with
before/after values in an append-only history. Reminders for missing timesheets and pending approvals
run on schedule (`python manage.py send_time_reminders`).

**Company overview and reports:** Super Admins land on `/overview` (HR can open it too): employees (total, active, on
leave today, joiners, resignations, by department), projects (active, completed, delayed, at risk,
overall progress, which ones need attention), tasks by stage and overdue, QA (critical, open, with
developers, waiting for QA, reopened, closed), leave and timesheets (pending approvals, who's away,
last week's timesheet status) and a 12-week trend. Every number opens the report behind it. Ten
reports (`/reports`): employees, joining and resignations, departments, task completion, developer
workload, project progress, QA performance, bug resolution, working hours (with expected hours and
missing timesheets) and leave. They share date, project, employee and department filters, have a
summary, a chart and a sortable table, and export to CSV from the server
(`/api/reports/<name>/?export=csv`). Each report only contains what the viewer may see.

**Calendar:** month / week views of issue due dates, approved leave and holidays; drag an issue to
reschedule it; a private iCal link (Calendar → Subscribe) for Google / Outlook / Apple Calendar.
The link is a secret token: anyone with it can read that person's feed, and "Reset link" revokes it.

## Who can do what

Seven roles: Super Admin, HR, Project Admin, Manager, QA Engineer, Developer, Viewer. Roles are
defined once in `backend/apps/accounts/rbac.py` and enforced by the API; on top of the role, access
follows project membership, the reporting line (Employee → manager) and ownership.

The full matrix, and the reasoning behind it, is in [docs/PERMISSIONS.md](docs/PERMISSIONS.md).
`backend/apps/accounts/tests/test_rbac.py` tests every role against every protected action.

## Run locally (no Docker)

Uses SQLite, in-memory WebSockets, and prints emails to the backend terminal.

```bash
# Terminal 1 – backend
cd backend
python3.12 -m venv .venv            # first time only
.venv/bin/pip install -r requirements.txt
.venv/bin/python manage.py migrate
.venv/bin/python manage.py seed_demo  # demo users, password Demo@12345
.venv/bin/python manage.py runserver

# Terminal 2 – frontend
cd frontend
npm install
npm run dev
```

Open http://localhost:5173 and log in:

| Email | Role |
| --- | --- |
| admin@example.com | Super Admin |
| hr@example.com | HR |
| manager@example.com | Manager |
| dev@example.com | Developer |
| kabir@example.com | Project Admin |
| sara@example.com | QA Engineer |

Try it: log in as `dev@example.com` in one browser and `hr@example.com` in another (or a
private window). As HR, open **Notifications → New announcement** and send it. The developer's
bell updates instantly.

Other URLs: Django Admin http://localhost:8000/admin/ · API docs http://localhost:8000/api/docs/

## Run with Docker

```bash
cp .env.example .env
docker compose up --build
docker compose exec backend python manage.py seed_demo
```

Runs PostgreSQL, Redis, Django (Daphne), a Celery worker and the React dev server.

## Tests

```bash
cd backend && .venv/bin/pytest
```

## Sign-in security

- Access tokens last 60 minutes; refresh tokens 7 days.
- **Sign out** revokes that device's refresh token on the server (`POST /api/auth/logout/`), so a copied token
  can't sign back in. Other devices stay signed in.
- **Setting a new password** (invite or reset link) revokes every refresh token the person has: signed out everywhere.
- **Offboarding** blocks refresh, login, files, calendar feed, live notifications and push immediately.
- Login is rate-limited per account (10/min) and per IP (30/min).
- An already-issued access token keeps working until it expires (at most 60 minutes).

## How a notification works

1. Code calls `notify(user, verb, title, ...)` in `apps/notifications/services.py`.
2. It saves a `Notification` row (with its category), then after the DB commit:
   - sends it to the WebSocket group `user_<id>`. Every open tab shows the badge and a toast, and plays the chime if sound is on;
   - queues a **browser push** (Celery → Web Push/VAPID → `/sw.js`) when the person has a subscribed browser and no Tracker tab is visible and focused;
   - queues an **email** if they want one.
3. Each channel needs both the person's master switch and that event's switch (Settings → Notifications).

To add a new event, add it to `EVENTS` in `apps/notifications/models.py` (category, label,
push/email defaults) and call `notify()` where it happens. Full details, browser limits and the
delivery test checklist: [docs/NOTIFICATIONS.md](docs/NOTIFICATIONS.md).

## Project layout

```
backend/
  config/            settings, urls, asgi (HTTP + WebSocket), celery
  apps/accounts/     User model, roles, login, invite / set password, WebSocket JWT auth
  apps/employees/    Employee, Department, API, seed_demo command
  apps/notifications/ Notification, settings, push subscriptions; notify(), consumer, push (VAPID), API, email/push tasks
  apps/projects/     Project, Module, Issue, Bug, Checklist, Attachment, Comment, Activity;
                     bugs.py (QA lifecycle rules), services.py (history + notifications),
                     bug_views.py (bug API, dashboards, reports), dashboard and workload APIs
  apps/timesheets/   TimeEntry, weekly Timesheet (submit / approve / lock)
  apps/leave/        LeaveType, Holiday, LeaveRequest, balances, who's off
  apps/reports/      Delivery / time / leave / people reports (no models)
  apps/calendars/    Calendar events API and token-based iCal feed
frontend/src/
  api.ts auth.tsx notifications.tsx   API client, login state, live socket
  lib/               issue display metadata (colors, labels), shared queries
  components/        Layout (sidebar + top bar), Bell, CreateIssueModal, ui (Avatar, Modal, chips…)
  pages/             Login, SetPassword, Dashboard, Projects, ProjectBoard, Issues, IssueDetail,
                     Bugs (dashboards, list, reports), BugForm, Workload,
                     Calendar, TimeTracking, Leave, Reports, Employees (directory + overview),
                     EmployeeProfile, EmployeeForm, Departments,
                     Notifications, NotificationSettings (settings + theme)
```

## Before production

- Set a strong `SECRET_KEY`, `DEBUG=0`, real `ALLOWED_HOSTS`, SMTP settings.
- Serve the built frontend (`npm run build`) and proxy `/api`, `/ws`, `/media` with Nginx
  (enable WebSocket upgrade headers for `/ws`). Never serve `backend/private_media/` directly:
  attachments must go through `/api/files/…` so access is checked.
- Run `celery -A config beat` (or a daily cron of `manage.py send_due_reminders`) for due-date reminders.
  Beat also runs `flushexpiredtokens` nightly to prune the refresh-token blacklist.
- Set `REDIS_URL` so login rate limits are shared across server processes.
- Back up `private_media/` with the database: it holds bug evidence and attachments.
- Keep it on the internal network or VPN.
