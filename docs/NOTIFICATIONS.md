# Notifications

How Tracker tells people about work, and what it can and can't promise.

## Channels

| Channel | When it shows | How |
| --- | --- | --- |
| **Notification center** | Always (history) | Saved in the database; `/notifications`, the bell and the workspace tab |
| **Real-time in-app** | While a Tracker tab is open | Django Channels WebSocket `/ws/notifications/`: toast, chime, live unread count across tabs |
| **Browser push** | Tracker in the background, minimised or closed | Web Push API + VAPID, sent by a Celery task; shown by the service worker `/sw.js` |
| **Email** | Per preference | Celery task, Django email backend |

Every notification goes through `apps.notifications.services.notify()`. It saves the record, then
**after the database transaction commits** sends it on each channel the person wants. A rolled-back
change never notifies anyone, and nobody is notified about their own action.

### Who gets a push, and when

1. The event's channel must be on in **both** the person's master switch and that event's switch
   (Settings → Notifications).
2. The person must have at least one browser subscribed.
3. If a Tracker tab of theirs is **visible and focused** right now, push is skipped: the in-app toast
   and chime already show it, so they don't get the same alert twice. Each tab reports this
   ("presence") over the WebSocket on focus, blur and visibility changes, and every 20 s while
   visible. It expires after 45 s if a tab disappears without saying so.
4. If in-app is off for that event, push is sent even while they're looking at Tracker.

**Important administrative updates** (Notifications → New announcement → "Important") always show in
the app, can't be muted there, stay on screen until dismissed, and are pushed with high urgency.

## Events

Push/Email columns are the defaults; everyone can change them per event.

| Category | Event | Verb | Who gets it | Push | Email |
| --- | --- | --- | --- | :-: | :-: |
| Tasks | A task is assigned to me | `issue_assigned` | New assignee | on | on |
| Tasks | A task of mine is reassigned to someone else | `issue_reassigned` | Previous assignee | on | off |
| Tasks | Tasks I'm on are changed | `issue_updated` | Assignee, collaborators (not the reporter) | off | off |
| Tasks | Someone comments on my tasks | `issue_commented` | Assignee, reporter, collaborators | on | off |
| Tasks | Tasks I'm on change status | `issue_status_changed` | Assignee, reporter, collaborators | off | off |
| Tasks | A task I'm on is completed | `issue_completed` | Assignee, reporter, collaborators | on | off |
| Tasks | I'm added to a task as a collaborator | `issue_collaborator` | The person added | on | off |
| Tasks | Something blocking my task is finished | `issue_unblocked` | Assignee of the waiting task | on | off |
| Tasks | My task's deadline is approaching | `issue_due_soon` | Assignee (day before, 09:00) | on | on |
| Tasks | My task is overdue | `issue_overdue` | Assignee and reporter (first day late, 09:00) | on | on |
| Bugs | A bug is assigned to me | `bug_assigned` | Developer | on | on |
| Bugs | A bug I'm on is reassigned | `bug_reassigned` | Previous developer and the QA engineer | on | off |
| Bugs | Someone comments on my bugs | `bug_commented` | Developer, reporter, QA engineer, collaborators | on | off |
| Bugs | A developer starts fixing a bug I reported | `bug_in_progress` | QA engineer and reporter | off | off |
| Bugs | A bug is fixed and submitted for QA | `bug_ready_for_qa` | QA engineer (or reporter) | on | on |
| Bugs | QA reopens a bug I fixed | `bug_reopened` | Developer | on | on |
| Bugs | A bug I fixed is verified and closed | `bug_verified` | Developer, reporter, collaborators | on | off |
| Bugs | Other status changes on my bugs | `bug_status_changed` | Everyone on the bug | off | off |
| People | A new employee is registered | `employee_registered` | HR and Super Admins | off | on |
| People | A new employee activates their account | `employee_joined` | HR, Super Admins and the manager | off | off |
| People | An employee resigns | `employee_resigned` | HR and Super Admins | on | on |
| People | Welcome message | `welcome` | The new employee | off | off |
| People | Someone joins my team | `team_member_joined` | The manager | on | off |
| People | Someone on my team resigns | `team_member_leaving` | The manager | on | on |
| People | My manager changes | `manager_changed` | The employee | on | on |
| People | My role changes | `role_changed` | The employee | on | on |
| People | My department or designation changes | `job_changed` | The employee | off | on |
| Leave | Someone submits leave for me to approve | `leave_requested` | Approver(s) | on | on |
| Leave | My leave is approved or rejected | `leave_decided` | The requester (and the manager on an HR exception) | on | on |
| Leave | Leave is cancelled by the other side | `leave_cancelled` | Approver, or the employee | on | on |
| Leave | Leave waiting for my approval for over a day | `leave_pending_reminder` | Approver(s), one summary | off | on |
| Timesheets | Someone submits a timesheet to me | `timesheet_submitted` | Approver(s) | on | off |
| Timesheets | My timesheet is approved | `timesheet_approved` | The employee | on | off |
| Timesheets | My timesheet is rejected and returned for correction | `timesheet_returned` | The employee | on | on |
| Timesheets | Comment on a timesheet | `timesheet_comment` | The employee or reviewer | on | off |
| Timesheets | An admin reopened or corrected a timesheet | `timesheet_corrected` | The employee and the reviewer | on | on |
| Timesheets | My last week isn't submitted (Monday) | `timesheet_missing` | The employee | on | on |
| Timesheets | Team timesheets missing (Monday) | `timesheet_missing_team` | The manager, one summary | off | on |
| Timesheets | Timesheets waiting for my approval for over a day | `timesheet_pending_reminder` | Approver(s), one summary | off | on |
| Company | Company and department announcements | `announcement` | Everyone or one department | on | on |
| Company | Important administrative updates **(important)** | `admin_update` | Everyone or one department | on | on |

The due reminders run daily at 09:00 (`celery -A config worker -B`, or `python manage.py send_due_reminders`).
Missing-timesheet reminders run Monday 10:00 for the previous week and skip people who submitted,
joined later, or were on leave or holiday all week. Pending-approval reminders run weekdays 09:30
(`python manage.py send_time_reminders [--only missing|approvals]`).
"Rejected" and "returned for correction" are the same thing for timesheets: a rejected week unlocks
for the employee to fix and resubmit, and the manager's note says what to fix.

## Security

- Every notification query starts from `recipient = request.user`. Reading, unreading or deleting
  someone else's notification returns 404 or does nothing. Each WebSocket joins only its own
  `user_<id>` group, after JWT authentication.
- Push payloads are encrypted end-to-end for the browser (RFC 8291, aes128gcm): the push service
  can't read them. They carry only title, short text and a relative link.
- Push endpoints are accepted only on known push services (Google FCM, Mozilla, Apple, Microsoft
  WNS; `PUSH_ALLOWED_HOSTS`). This stops a forged subscription making the server call internal URLs.
- A browser belongs to whoever signed in last. Signing out turns push off on that browser, so the
  next person on a shared computer doesn't get your alerts.
- Subscriptions the push service reports as gone (404/410) are deleted. Ones that keep failing
  (10 times in a row) are dropped too.
- The VAPID private key never leaves the server; `/api/notifications/settings/` returns only the
  public key.

## Setup (production)

1. **Keys:** `python manage.py generate_vapid_keys`, then put `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`
   and `VAPID_SUBJECT=mailto:it@yourcompany.com` in the environment. Keep them for good: new keys
   invalidate every browser's subscription, and people must turn push on again. Without keys, push
   is off. In local dev (DEBUG) a pair is created once in `backend/.vapid.json` (git-ignored).
2. **HTTPS:** service workers and push only work on `https://` (or `http://localhost`).
3. **Redis:** set `REDIS_URL`. It's used for the channel layer, the Celery broker and the shared cache
   that holds presence. Without it, a multi-process deployment can't tell whether someone is looking.
4. **Celery:** run a worker with beat (`celery -A config worker -B`, as in `docker-compose.yml`).
   Locally without Redis, tasks run inline (eager), so a push or email is sent during the request.
5. **PostgreSQL:** set `DATABASE_URL` (Docker Compose already does). Local dev falls back to SQLite.
   Notifications are indexed by recipient + read state and recipient + category + date.
6. **Outbound network:** the server must reach the push services over HTTPS (port 443).

## Browser and operating-system limits

Browser push is **best effort**. Tracker hands each message to the browser's push service, which
keeps it for up to 24 hours (`PUSH_TTL_SECONDS`) and delivers it when it can. Tracker can't confirm
that a person saw it. Nothing arrives when:

- notifications are **blocked** for the site, or the person never turned push on for that browser;
- the device is **offline** for longer than the 24-hour TTL, or powered off;
- the **browser isn't running** at all (see the table);
- the OS is in **Do Not Disturb / Focus / Battery saver**, or notifications for the browser are turned
  off in OS settings (Tracker can't detect this);
- the person **signed out** on that browser, cleared site data, or uses a private/incognito window
  (no lasting subscription);
- the push service is down or the company network blocks it.

| Platform | Tab in background / minimised | All Tracker tabs closed, browser running | Browser fully quit |
| --- | --- | --- | --- |
| Chrome / Edge on Windows, macOS, Linux | ✓ | ✓ | ✗ on macOS/Linux. On Windows only if "Continue running background apps" is on (default on) |
| Firefox desktop | ✓ | ✓ | ✗ |
| Safari 16+ on macOS 13+ | ✓ | ✓ | ✓ (delivered by macOS) |
| Chrome / Firefox / Edge on Android | ✓ | ✓ | ✓ usually (delivered by Android). Aggressive battery savers on some phones delay or drop it |
| Safari on iPhone / iPad | Only after **Add to Home Screen** (iOS/iPadOS 16.4+), opened from the icon | same | ✓ for the Home Screen app |
| Any browser, incognito / private | Unreliable or unsupported | ✗ | ✗ |

Other differences:

- **Sound:** browsers decide whether a notification makes a sound. Tracker asks for a silent one when
  your Sound switch is off, but can't choose the tone, and some systems ignore the request. The
  in-app chime plays only while a Tracker tab is visible.
- **Important updates** use "stay until dismissed" (`requireInteraction`). Chrome and Edge on desktop
  honour it; Firefox, Safari and mobile don't.
- **App icon badge** (unread count on the icon) appears only where the Badging API exists
  (installed apps in Chrome/Edge and on iOS 16.4+ Home Screen apps).
- Browsers expect every push to show a notification. Tracker always shows one. It never sends a
  silent push.

## Testing delivery

Automated (run `pytest`; `apps/notifications/tests/`):

- Channel selection: master and per-event switches, important updates can't be muted, email follows
  preferences, nothing is pushed without a subscribed browser.
- Presence: push is skipped while a tab is visible and focused, and resumes when it isn't. The
  WebSocket presence messages set and clear it, including on disconnect.
- Web Push protocol: the real `pywebpush` request is captured and decrypted with the browser's key
  (aes128gcm), and its VAPID token is verified against our public key, the push service's origin
  and the TTL/urgency headers.
- Expired subscriptions (410) are removed. Unknown and internal endpoints are refused. A browser moves
  to whoever signs in. Test pushes reach only your own devices.
- Notification center: categories, unread counts by category, read/unread/delete limited to the owner.
- Events: bug assigned / reassigned / commented / in progress / ready for QA / verified; employee
  registered / joined / resigned; timesheet returned for correction.

Manual checklist, for each browser you support. Not automated: it needs a real browser, a real
push service and OS notification settings. Turn push on in Settings → Notifications first, then
use **Test now** or **Test in 10 s** (gives you time to minimise or close):

| State | What to do | Expected |
| --- | --- | --- |
| Open and focused | Have a colleague assign you a task | Toast + chime in Tracker, **no** OS notification |
| Open, another app in front | Click into another app, then trigger | OS notification; clicking it brings Tracker forward on the task |
| Minimised | Minimise the window, **Test in 10 s** | OS notification |
| Background tab | Switch to another tab, trigger | OS notification; the Tracker tab's unread count updates |
| All Tracker tabs closed | Close Tracker tabs (browser stays open), **Test in 10 s** | OS notification; clicking opens Tracker on the right page, marked read |
| Browser quit | Quit the browser, trigger, reopen later | See the table above: delivered on the next start or by the OS, or not at all |
| Device offline | Turn off Wi-Fi, trigger, reconnect within 24 h | Delivered after reconnecting |
| Permission blocked | Block notifications for the site | Settings shows "Blocked" with how to fix it; in-app still works |
| Sound off | Turn Sound off, trigger while visible / hidden | No chime; OS notification asks to be silent |
| Signed out | Sign out, trigger | Nothing on that browser; the device disappears from Settings |
