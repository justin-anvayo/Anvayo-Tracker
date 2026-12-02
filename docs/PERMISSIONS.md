# Permissions

Tracker has seven roles. What each may do is defined once, in
[`backend/apps/accounts/rbac.py`](../backend/apps/accounts/rbac.py), and enforced by the API.
The frontend reads the same answers from `/api/auth/me/` (and per issue / project), so hiding a
button is never the only protection.

Every row below is tested for every role in
[`backend/apps/accounts/tests/test_rbac.py`](../backend/apps/accounts/tests/test_rbac.py); the employee
lifecycle and privacy rows also in
[`backend/apps/employees/tests/test_lifecycle.py`](../backend/apps/employees/tests/test_lifecycle.py).
Change the code, this table and that test together.

## How access is decided

1. **Role**: what the role may do anywhere (the matrix below).
2. **Relationships** on top of the role:
   - **Project membership.** Without "all projects", people see and work only in projects they're a
     member or lead of. Anyone with direct reports also sees their reports' projects.
   - **Reporting line.** Managers approve their direct reports' leave and timesheets and see their time
     and phone numbers.
   - **Ownership.** Developers edit issues assigned to them, reported by them, or still unassigned.
     People edit their own time and leave and delete their own comments.
3. **Super Admin rights follow the role.** Django's `is_superuser` / `is_staff` flags are set from
   the role on every save, so promoting or demoting someone takes effect everywhere.

## Matrix

✓ = allowed · — = refused by the API · "own" / "reports" = only with that relationship

| Action | Super Admin | HR | Project Admin | Manager | QA Engineer | Developer | Viewer |
| --- | :-: | :-: | :-: | :-: | :-: | :-: | :-: |
| **People** | | | | | | | |
| Register and edit employees; send invites | ✓ | ✓ | — | — | — | — | — |
| Record resignation, withdraw it, offboard (never themselves) | ✓ | ✓ | — | — | — | — | — |
| HR overview and CSV export of the directory | ✓ | ✓ | — | — | — | — | — |
| See people who have left | ✓ | ✓ | — | — | — | — | — |
| Edit own photo, phone, skills, emergency contact | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| See someone's employment history | ✓ | ✓ | own + reports | own + reports | own + reports | own + reports | own |
| See someone's emergency contact | ✓ | ✓ | own | own | own | own | own |
| Grant or remove Super Admin; edit a Super Admin | ✓ | — | — | — | — | — | — |
| Change own role | ✓ | — | — | — | — | — | — |
| See colleagues' phone numbers | ✓ | ✓ | — | reports | — | — | — |
| Manage departments | ✓ | ✓ | — | — | — | — | — |
| Post announcements and important admin updates | ✓ | ✓ | — | — | — | — | — |
| Own notifications, settings, push devices | own | own | own | own | own | own | own |
| **Projects** | | | | | | | |
| Create projects | ✓ | — | ✓ | — | — | — | — |
| Edit project settings and members | ✓ | lead | ✓ | lead | lead | lead | — |
| Manage modules and the task workflow | ✓ | lead | ✓ | lead | lead | lead | — |
| Move a task outside the workflow's allowed moves | ✓ | lead | ✓ | lead | lead | lead | — |
| See projects they're not on | ✓ | ✓ (read) | ✓ | reports' | — | — | — |
| **Issues** (in projects they work on) | | | | | | | |
| Create issues, comment | ✓ | own projects | ✓ | ✓ | ✓ | ✓ | — |
| Edit issues assigned to them / reported / unassigned / collaborating on | ✓ | own projects | ✓ | ✓ | ✓ | ✓ | — |
| Join or leave an issue as a collaborator | ✓ | own projects | ✓ | ✓ | ✓ | ✓ | — |
| Add other people as collaborators | ✓ | — | ✓ | ✓ | ✓ | — | — |
| Subtasks, checklist, dependencies (on issues they can edit) | ✓ | own projects | ✓ | ✓ | ✓ | ✓ | — |
| Upload attachments / evidence | ✓ | own projects | ✓ | ✓ | ✓ | ✓ | — |
| Replace, re-caption or remove someone else's attachment | ✓ | lead | ✓ | ✓ | ✓ | — | — |
| Edit anyone's issues | ✓ | — | ✓ | ✓ | ✓ | — | — |
| Assign issues to other people | ✓ | — | ✓ | ✓ | ✓ | — | — |
| Take an issue themselves / unassign themselves | ✓ | own projects | ✓ | ✓ | ✓ | ✓ | — |
| Delete other people's issues | ✓ | lead | ✓ | lead | lead | lead | — |
| **Bugs** (in projects they work on) | | | | | | | |
| Report a bug | ✓ | own projects | ✓ | ✓ | ✓ | ✓ | — |
| Assign a bug to a developer / change its QA engineer | ✓ | — | ✓ | ✓ | ✓ | — | — |
| Start work, mark fixed (with fix details) | ✓ | — | ✓ | ✓ | ✓ | assignee | — |
| Not a bug / duplicate / can't reproduce (with a reason) | ✓ | — | ✓ | ✓ | ✓ | assignee | — |
| Start QA testing, verify and close | ✓ | — | — | — | ✓ (not their own fix) | — | — |
| Reopen (with a reason) | ✓ | reporter | reporter | reporter | ✓ | reporter | — |
| **My workspace** | | | | | | | |
| Open /workspace (own tasks, bugs, leave, time, notifications) | own | — | own | own | own | own (lands here after login) | — |
| **Workload** | | | | | | | |
| See the workload page | ✓ | — | ✓ | reports + led projects | led projects | led projects | — |
| **Time** | | | | | | | |
| Log hours, submit timesheets | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | — |
| View others' time | ✓ | ✓ | ✓ | reports | reports | reports | — |
| Approve timesheets | ✓ | reports | reports | reports | reports | reports | — |
| Comment on a timesheet | ✓ | reports + own | reports + own | reports + own | reports + own | reports + own | — |
| Reopen or correct an approved timesheet | ✓ (not own) | — | — | — | — | — | — |
| **Leave** | | | | | | | |
| Apply for leave | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Approve leave within policy | ✓ | ✓ | reports | reports | reports | reports | — |
| Approve leave outside policy (exceptions) | ✓ | ✓ | — | — | — | — | — |
| Leave types, quotas, rules, holidays, weekends | ✓ | ✓ | — | — | — | — | — |
| **Reports** (columns: Super Admin, HR, Project Admin, Manager, QA, Developer, Viewer) | | | | | | | |
| Company overview (`/overview`) | ✓ | ✓ | — | — | — | — | — |
| Employees | ✓ | ✓ | — | direct reports | — | — | — |
| Joining and resignations, Departments | ✓ | ✓ | — | — | — | — | — |
| Task completion, Developer workload, Project progress | ✓ | — | ✓ | their projects / team | — | — | — |
| QA performance | ✓ | — | ✓ | their projects | own row | — | — |
| Bug resolution | ✓ | — | ✓ | their projects | their projects | — | — |
| Working hours | ✓ | ✓ | ✓ | self + reports | own | own | — |
| Leave | ✓ | ✓ | — | self + reports | — | — | — |

Reports are built on the server for the person asking. Filters (dates, project, employee,
department) only narrow that scope: asking for someone outside it returns no rows, not an error that
confirms they exist. The CSV export runs the same code, so it never contains more than the screen.
Phone numbers appear in the employee report only for roles with `view_personal_details`. Cell text
that starts with `=`, `+`, `-` or `@` is prefixed with `'` so spreadsheets don't run it as a formula.

Rules that apply to everyone:

- Issues can only be assigned to active project members who can work on issues (not Viewers).
- Nobody approves their own leave or timesheet, except a Super Admin.
- Leave goes to the manager. It goes to HR and Super Admins too when there's no manager, the manager
  is on leave that day, the request waited longer than the policy's escalation days, or it breaks a
  rule (over balance, short notice, backdated, too long). Only HR or a Super Admin can approve a
  request that breaks a rule, and they must write a reason; it's marked "approved as exception".
  Rejecting always needs a reason.
- Leave documents are in private storage behind signed, expiring links, for the employee and the
  people who can approve their leave only.
- An approved timesheet is locked. The only ways to change it are a Super Admin reopening it
  (back to the employee, with a reason) or correcting entries directly (one all-or-nothing step with
  a reason). Both are recorded in the timesheet history with before/after values, and the history
  can't be edited or deleted. Nobody corrects their own timesheet (permission `correct_timesheets`).
- A reporting line can't loop (A reports to B, B reports to A).
- Nobody can offboard themselves.
- A developer never closes their own bug: only QA verifies, and QA can't verify a fix they made themselves.
- A bug's status only changes through the bug actions; dragging it on a board or editing its task status is refused.
- The personal workspace only ever shows the signed-in person's own records: tasks and bugs assigned to
  them in projects they can still see, their own leave and timesheets, and notifications sent to them.
  `/api/workspace/` takes no user parameter, and `/api/time/timesheets/?scope=mine` ignores reports.
- Notifications, notification settings and push devices are strictly personal: nobody (not even a
  Super Admin) can list, read or change another person's. See [NOTIFICATIONS.md](NOTIFICATIONS.md).
- Attachment links are signed for one person and expire after 6 hours. The person must still be
  active and still able to see the project when the file is opened. SVG, HTML and other unknown
  types always download instead of opening in the browser.

## Not built yet

- **Audit history** of admin actions (who changed a role or record) needs an audit log.
- **Editable permissions** for Super Admins. Roles are fixed in code on purpose: a matrix that is
  tested end to end is safer than one that can drift at runtime.
