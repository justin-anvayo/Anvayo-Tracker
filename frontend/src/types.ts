export type Role = "super_admin" | "hr" | "project_admin" | "manager" | "qa" | "developer" | "viewer";

export const ROLES: { value: Role; label: string }[] = [
  { value: "super_admin", label: "Super Admin" },
  { value: "hr", label: "HR" },
  { value: "project_admin", label: "Project Admin" },
  { value: "manager", label: "Manager" },
  { value: "qa", label: "QA Engineer" },
  { value: "developer", label: "Developer" },
  { value: "viewer", label: "Viewer" },
];

export type EmployeeStatus = "active" | "on_leave" | "notice" | "resigned";

export const STATUSES: { value: EmployeeStatus; label: string }[] = [
  { value: "active", label: "Active" },
  { value: "on_leave", label: "On long leave" },
  { value: "notice", label: "Serving notice" },
  { value: "resigned", label: "Left" },
];

export type EmploymentType = "full_time" | "part_time" | "contract" | "intern";

export const EMPLOYMENT_TYPES: { value: EmploymentType; label: string }[] = [
  { value: "full_time", label: "Full-time" },
  { value: "part_time", label: "Part-time" },
  { value: "contract", label: "Contract" },
  { value: "intern", label: "Intern" },
];

export interface Me {
  id: number;
  email: string;
  first_name: string;
  last_name: string;
  full_name: string;
  role: Role;
  is_hr_or_admin: boolean;
  employee_id: number | null;
  can_manage_projects: boolean;
  /** Sent by the API from backend/apps/accounts/rbac.py; the server enforces the same rules. */
  permissions: {
    // Role permissions
    manage_employees: boolean;
    view_personal_details: boolean;
    manage_departments: boolean;
    manage_leave_settings: boolean;
    approve_all_leave: boolean;
    approve_all_time: boolean;
    view_all_time: boolean;
    see_all_projects: boolean;
    manage_all_projects: boolean;
    work_on_issues: boolean;
    manage_issues: boolean;
    verify_bugs: boolean;
    log_time: boolean;
    announce: boolean;
    grant_super_admin: boolean;
    correct_timesheets: boolean;
    view_company_overview: boolean;
    // Combined with the reporting line
    approve_time: boolean;
    view_team_time: boolean;
    approve_leave: boolean;
    has_reports: boolean;
    /** Admins, project admins, managers and project leads. */
    view_workload: boolean;
    reports: ReportName[];
    // Older names
    manage_people: boolean;
    manage_projects: boolean;
    all_projects: boolean;
    edit_issues: boolean;
    manage_leave: boolean;
  };
}

export interface Department {
  id: number;
  name: string;
  head: number | null;
  head_name: string | null;
  employee_count: number;
}

export interface Employee {
  id: number;
  user_id: number;
  /** Assigned automatically (EMP001…). */
  emp_code: string;
  first_name: string;
  last_name: string;
  full_name: string;
  email: string;
  role: Role;
  /** Blank unless the viewer is HR / admin, the person, or their manager. */
  phone: string;
  department: number;
  department_name: string;
  designation: string;
  manager: number | null;
  manager_name: string | null;
  employment_type: EmploymentType;
  employment_type_display: string;
  join_date: string;
  resignation_date: string | null;
  exit_date: string | null;
  exit_reason: string;
  status: EmployeeStatus;
  status_display: string;
  account_status: "invited" | "active" | "disabled";
  photo: string | null;
  skills: string;
  experience_years: string;
  tenure_years: number;
  total_experience_years: number;
  /** null when the viewer may not see emergency contacts. */
  emergency_contact_name: string | null;
  emergency_contact_relation: string | null;
  emergency_contact_phone: string | null;
  projects: { id: number; key: string; name: string; color: string }[];
  reports_count: number;
  /** Only for HR / admin and the person. */
  profile_completion: { percent: number; missing: string[] } | null;
  can: { edit: boolean; edit_own_profile: boolean; view_history: boolean; view_emergency_contact: boolean; lifecycle: boolean };
  created_at: string;
}

export type HistoryKind =
  | "joined" | "activated" | "designation" | "department" | "manager" | "role" | "status" | "employment_type"
  | "join_date" | "resignation" | "resignation_withdrawn" | "exit";

export interface EmployeeHistoryEntry {
  id: number;
  kind: HistoryKind;
  kind_display: string;
  old_value: string;
  new_value: string;
  effective_date: string;
  note: string;
  changed_by_name: string | null;
  created_at: string;
}

export interface OffboardingImpact {
  open_issues: number;
  direct_reports: { id: number; name: string }[];
  led_projects: { id: number; key: string; name: string }[];
  pending_leave: number;
  suggested_manager: number | null;
}

export interface PersonCard {
  id: number;
  name: string;
  designation: string;
  department: string;
  photo: string | null;
  date?: string | null;
  years?: number;
}

export interface EmployeeOverview {
  totals: {
    total: number; active: number; on_leave_today: number; new_this_month: number; serving_notice: number;
    left_this_year: number; left_total: number; without_manager: number; pending_invites: number; upcoming_joiners: number;
  };
  by_department: { id: number; name: string; count: number }[];
  by_role: { role: Role; label: string; count: number }[];
  by_employment_type: { type: EmploymentType; label: string; count: number }[];
  on_leave_today: PersonCard[];
  new_joiners: PersonCard[];
  upcoming_joiners: PersonCard[];
  without_manager: PersonCard[];
  leaving: PersonCard[];
  recently_left: PersonCard[];
  anniversaries: PersonCard[];
}

export type NotificationCategory = "task" | "bug" | "hr" | "leave" | "timesheet" | "system";

export interface AppNotification {
  id: number;
  verb: string;
  category: NotificationCategory;
  category_label: string;
  important: boolean;
  actor_photo: string | null;
  title: string;
  message: string;
  link: string;
  is_read: boolean;
  actor_name: string | null;
  created_at: string;
}

export interface Page<T> {
  count: number;
  next: string | null;
  previous: string | null;
  results: T[];
}

export interface UserMini {
  id: number;
  full_name: string;
  email: string;
  photo: string | null;
}

export type ProjectState = "planning" | "active" | "on_hold" | "completed" | "cancelled";

export interface Workflow {
  /** Enabled columns, in board order. */
  statuses: IssueStatus[];
  /** from → allowed targets. A status missing here can move anywhere. */
  transitions: Partial<Record<IssueStatus, IssueStatus[]>>;
}

export interface Project {
  id: number;
  key: string;
  name: string;
  description: string;
  color: string;
  lead: number | null;
  lead_detail: UserMini | null;
  members: number[];
  member_count: number;
  status: ProjectState;
  status_display: string;
  priority: number;
  start_date: string | null;
  /** Expected completion date. */
  target_date: string | null;
  workflow: Workflow;
  is_archived: boolean;
  issue_count: number;
  open_count: number;
  done_count: number;
  cancelled_count: number;
  task_count: number;
  bug_count: number;
  open_bug_count: number;
  overdue_count: number;
  /** Completed ÷ (all − cancelled), top-level issues only. */
  progress: number;
  is_overdue: boolean;
  modules: { id: number; name: string }[];
  created_at: string;
  /** Current user may edit settings and members (project admin or this project's lead). */
  can_manage: boolean;
  /** Current user may create and work on issues here. */
  can_work: boolean;
}

export interface ProjectModule {
  id: number;
  project: number;
  name: string;
  description: string;
  lead: number | null;
  lead_detail: UserMini | null;
  issue_count: number;
  open_count: number;
}

export type IssueStatus = "backlog" | "todo" | "in_progress" | "in_review" | "blocked" | "done" | "cancelled";
export type IssueType = "task" | "bug" | "story" | "epic";

export type BugState =
  | "open" | "assigned" | "in_progress" | "fixed" | "under_qa" | "verified" | "reopened" | "rejected" | "duplicate" | "cannot_reproduce";
export type Severity = "critical" | "major" | "minor" | "trivial";
export type BugEnvironment = "development" | "staging" | "production";
export type BugPlatform = "web" | "android" | "ios";

export interface BugBrief {
  code: string;
  status: BugState;
  status_display: string;
  severity: Severity;
  environment: BugEnvironment;
  platform: BugPlatform;
  reopen_count: number;
  qa_owner_detail: UserMini | null;
}

export interface Bug extends BugBrief {
  number: number;
  severity_display: string;
  environment_display: string;
  platform_display: string;
  browser: string;
  browser_version: string;
  device: string;
  os: string;
  steps_to_reproduce: string;
  expected_result: string;
  actual_result: string;
  qa_owner: number | null;
  reported_on: string;
  fix_details: string;
  duplicate_of: number | null;
  duplicate_of_code: string | null;
  duplicate_of_issue: number | null;
  duplicates: { code: string; issue: number }[];
  fixed_at: string | null;
  closed_at: string | null;
  /** Statuses the current user may move this bug to (decided by the API). */
  allowed_moves: BugState[];
}

export interface IssueMini {
  id: number;
  key: string;
  title: string;
  type: IssueType;
  status: IssueStatus;
  status_display: string;
  priority: number;
  due_date: string | null;
  assignee_detail: UserMini | null;
  project: number;
  bug_code: string | null;
}

export interface Issue {
  id: number;
  key: string;
  number: number;
  project: number;
  project_key: string;
  project_name: string;
  project_color: string;
  title: string;
  description: string;
  type: IssueType;
  status: IssueStatus;
  status_display: string;
  priority: number;
  module: number | null;
  module_name: string | null;
  parent: number | null;
  parent_key: string | null;
  assignee: number | null;
  assignee_detail: UserMini | null;
  reporter_detail: UserMini | null;
  collaborators: number[];
  collaborators_detail: UserMini[];
  blocked_by: number[];
  related: number[];
  start_date: string | null;
  due_date: string | null;
  estimate_hours: string | null;
  story_points: number | null;
  labels: string;
  comment_count: number;
  attachment_count: number;
  /** Minutes logged (actual hours = time_spent / 60). */
  time_spent: number;
  subtask_count: number;
  subtask_done: number;
  checklist_count: number;
  checklist_done: number;
  open_blockers: number;
  /** Who assigned it to the current assignee (or created it), and when. */
  assigned_by_id: number | null;
  assigned_by_name: string | null;
  assigned_at: string | null;
  progress: number | null;
  is_overdue: boolean;
  bug: BugBrief | null;
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
  /** What the current user may do with this issue, decided by the API. */
  permissions: IssuePermissions;
}

export interface ChecklistItem {
  id: number;
  text: string;
  is_done: boolean;
  position: number;
  done_by_name: string | null;
  done_at: string | null;
}

export interface Attachment {
  id: number;
  name: string;
  size: number;
  content_type: string;
  kind: "image" | "video" | "log" | "file";
  caption: string;
  uploaded_by_detail: UserMini | null;
  created_at: string;
  updated_at: string;
  /** Signed, expiring link: works in <img>/<video> without a token. */
  url: string;
  can_change: boolean;
}

export interface IssueDetail extends Omit<Issue, "bug"> {
  parent_detail: IssueMini | null;
  subtasks: IssueMini[];
  checklist: ChecklistItem[];
  blocked_by_detail: IssueMini[];
  blocks_detail: IssueMini[];
  related_detail: IssueMini[];
  attachments: Attachment[];
  bug: Bug | null;
}

export interface IssuePermissions {
  edit: boolean;
  /** Assign to someone other than yourself. */
  assign: boolean;
  delete: boolean;
  comment: boolean;
  /** QA: verify fixes and reopen bugs. */
  verify: boolean;
  /** Manage the project: delete anyone's comments. */
  moderate: boolean;
  /** Join or leave as a collaborator. */
  collaborate: boolean;
  /** Move outside the project's workflow rules (project admins and the lead). */
  override_workflow: boolean;
}

export interface Comment {
  id: number;
  body: string;
  author_detail: UserMini | null;
  created_at: string;
}

export interface Activity {
  id: number;
  action: string;
  detail: string;
  actor_detail: UserMini | null;
  issue_id: number;
  issue_key: string;
  issue_title: string;
  created_at: string;
}

export type ReportName =
  | "employees" | "joiners_leavers" | "departments" | "tasks" | "workload" | "qa" | "bugs" | "projects" | "time" | "leave";

export type ReportFilter = "date" | "project" | "user" | "department";
export interface ReportMeta {
  key: ReportName;
  label: string;
  group: string;
  description: string;
  filters: ReportFilter[];
  default_range: "30" | "year" | "whole_year" | "";
  date_meaning: string;
  options: { key: string; label: string; default: string; choices: { value: string; label: string }[] }[];
}
export type ReportCellKind = "text" | "number" | "minutes" | "percent" | "date" | "bool" | "days";
export interface ReportColumn { key: string; label: string; kind: ReportCellKind }
export type ReportRow = Record<string, string | number | boolean | null> & { _link?: string };
export interface ReportResult {
  report: ReportMeta;
  summary: { label: string; value: number | string | null; kind: ReportCellKind; hint: string }[];
  chart: { data: Record<string, string | number>[]; x: string; series: { key: string; label: string }[]; stacked: boolean; unit: string } | null;
  columns: ReportColumn[];
  rows: ReportRow[];
  truncated: boolean;
  notes: string[];
}

export interface CompanyOverview {
  period: { days: number; from: string; to: string };
  employees: {
    total: number; active: number; on_leave_today: number; long_leave: number; notice: number;
    joined: number; resigned: number; left: number; by_department: { id: number; name: string; count: number }[];
  };
  projects: {
    active: number; planning: number; on_hold: number; completed: number; cancelled: number; delayed: number; at_risk: number; progress: number;
    attention: { id: number; key: string; name: string; color: string; schedule: string; progress: number; elapsed: number | null;
      target_date: string | null; days_late: number | null; lead: string | null; overdue: number }[];
  };
  tasks: { total: number; pending: number; in_progress: number; in_review: number; blocked: number; completed: number; cancelled: number;
    overdue: number; completed_period: number; created_period: number };
  qa: { total: number; open: number; critical: number; unassigned: number; with_developers: number; waiting_qa: number; reopened: number;
    closed: number; dismissed: number; reported_period: number; closed_period: number };
  leave_time: {
    leave_pending: number; leave_oldest_days: number | null; leave_approved: number; leave_approved_days: number;
    away_today: { user: UserMini; type: string; color: string; until: string; half_day: boolean }[]; away_count: number;
    timesheets_pending: number; timesheets_approved_period: number; hours_period: number;
    last_week: { week_start: string; expected: number; approved: number; submitted: number; returned: number; not_submitted: number };
  };
  trend: { week: string; tasks_done: number; bugs_reported: number; bugs_closed: number }[];
}

export interface TimeEntry {
  id: number;
  user_detail: UserMini;
  issue: number | null;
  issue_key: string | null;
  issue_title: string | null;
  project: number | null;
  project_name: string | null;
  project_color: string | null;
  date: string;
  minutes: number;
  description: string;
  billable: boolean;
  created_at: string;
}

export type TimesheetStatus = "draft" | "submitted" | "approved" | "rejected";

export interface Timesheet {
  id: number;
  user_detail: UserMini;
  week_start: string;
  status: TimesheetStatus;
  submitted_at: string | null;
  reviewer_detail: UserMini | null;
  reviewed_at: string | null;
  note: string;
  total_minutes: number;
}

export interface Week {
  week_start: string;
  user: number;
  status: TimesheetStatus;
  timesheet: Timesheet | null;
  entries: TimeEntry[];
  days: { date: string; minutes: number; off?: string | null; off_fraction?: number }[];
  total: number;
  billable: number;
  expected_minutes: number;
  events: TimesheetEvent[];
  can_edit: boolean;
  can_submit: boolean;
  can_withdraw: boolean;
  can_review: boolean;
  can_comment: boolean;
  can_reopen: boolean;
  can_correct: boolean;
}

export interface EntrySnapshot { id: number; date: string; minutes: number; billable: boolean; description: string; issue: number | null; issue_key: string | null; project: number | null }

export interface TimesheetEvent {
  id: number;
  action: "submitted" | "withdrawn" | "approved" | "returned" | "comment" | "reopened" | "corrected";
  action_display: string;
  actor_detail: UserMini | null;
  text: string;
  changes: { op?: "add" | "change" | "delete"; before?: EntrySnapshot | null; after?: EntrySnapshot | null; total_minutes?: number }[];
  created_at: string;
}

export interface LeaveType {
  id: number;
  name: string;
  code: string;
  color: string;
  annual_quota: string;
  is_paid: boolean;
  is_active: boolean;
  order: number;
  carry_forward_max: string;
  allow_half_day: boolean;
  counts_non_working_days: boolean;
  reason_required: boolean;
  /** Ask for a document when longer than this many days; "0" = always; null = never. */
  document_required_over: string | null;
  min_notice_days: number;
  max_consecutive_days: string;
}

export interface LeaveBalance {
  leave_type: number;
  name: string;
  code: string;
  color: string;
  is_paid: boolean;
  quota: number | null;
  carried_forward: number;
  entitled: number | null;
  used: number;
  pending: number;
  remaining: number | null;
  allow_half_day: boolean;
  reason_required: boolean;
  document_required_over: number | null;
  min_notice_days: number;
  counts_non_working_days: boolean;
}

export interface LeavePolicy {
  weekend_days: number[];
  half_day_enabled: boolean;
  backdate_days: number;
  escalate_after_days: number;
  updated_at: string | null;
  updated_by_detail: UserMini | null;
}

export interface LeaveException { code: "balance" | "notice" | "backdated" | "too_long"; message: string }

export interface LeavePreview {
  days: number;
  errors: Record<string, string>;
  exceptions: LeaveException[];
  document_required: boolean;
  document_missing: boolean;
  routed_to: string;
}

export interface LeaveDocument {
  id: number;
  name: string;
  size: number;
  content_type: string;
  created_at: string;
  url: string;
}

export type LeaveStatus = "pending" | "approved" | "rejected" | "cancelled";

export interface LeaveRequest {
  id: number;
  user_detail: UserMini;
  department: string | null;
  leave_type: number;
  leave_type_detail: LeaveType;
  start_date: string;
  end_date: string;
  half_day: boolean;
  half_day_part: "" | "first" | "second";
  days: string;
  reason: string;
  status: LeaveStatus;
  approver_detail: UserMini | null;
  decided_at: string | null;
  decision_note: string;
  exceptions: LeaveException[];
  override: boolean;
  cancelled_by_detail: UserMini | null;
  cancelled_at: string | null;
  documents: LeaveDocument[];
  created_at: string;
  waiting_on: string[];
  can_approve: boolean;
  can_reject: boolean;
  needs_note: boolean;
  can_cancel: boolean;
  can_add_documents: boolean;
}

export interface Holiday {
  id: number;
  date: string;
  name: string;
}

export interface WorkloadRow {
  user: UserMini;
  designation: string;
  open: number;
  pending: number;
  in_progress: number;
  blocked: number;
  overdue: number;
  completed: number;
  bugs_open: number;
  open_estimate_hours: number;
  completed_estimate_hours: number;
  completed_actual_hours: number;
  logged_hours: number;
}

export interface Workload {
  range: { from: string; to: string };
  totals: Omit<WorkloadRow, "user" | "designation">;
  people: WorkloadRow[];
}

export interface BugCard {
  id: number;
  code: string;
  key: string;
  title: string;
  status: BugState;
  status_display: string;
  severity: Severity;
  priority: number;
  due_date: string | null;
  project_key: string;
  project_color: string;
  module: string | null;
  reopen_count: number;
  assignee: UserMini | null;
  qa_owner: UserMini | null;
  is_overdue: boolean;
  updated_at: string;
}

export interface BugDashboard {
  as: "qa" | "developer";
  counts: Record<string, number | null>;
  lists: Record<string, BugCard[]>;
  team: { open: number; critical_open: number; overdue: number; ready_for_qa: number; reopened: number; closed_this_month: number };
}

export interface BugReport {
  range: { from: string; to: string };
  totals: {
    reported: number; closed: number; open: number; critical_open: number; overdue: number; reopened: number;
    reopen_rate: number; avg_resolution_days: number | null; avg_fix_days: number | null;
  };
  by_severity: { key: Severity; label: string; open: number; reported: number }[];
  by_status: { key: BugState; label: string; count: number }[];
  by_environment: { key: BugEnvironment; label: string; count: number }[];
  trend: { week: string; reported: number; closed: number }[];
  by_project: { key: string; name: string; color: string; reported: number; closed: number; open: number; critical_open: number }[];
  by_module: { project: string; module: string; reported: number; closed: number; open: number; critical_open: number }[];
  by_developer: { user: UserMini; assigned: number; fixed: number; verified: number; reopened: number; open: number; avg_fix_days: number | null }[];
  by_qa: { user: UserMini; reported: number; verified: number; reopened: number; rejected_by_dev: number; waiting: number }[];
}

/** /api/workspace/: the signed-in person's own numbers. */
export interface WorkspaceSummary {
  tasks: { total: number; pending: number; in_progress: number; blocked: number; completed: number; completed_this_week: number };
  bugs: { assigned: number; reopened: number; awaiting_qa: number; critical: number; overdue: number };
  overdue: number;
  due_this_week: number;
  week_end: string;
  time: { week_start: string; week_minutes: number; today_minutes: number; week_status: TimesheetStatus; rejected_weeks: number };
  leave: { left: number; pending: number };
  unread: number;
}

export interface PushDevice {
  id: number;
  label: string;
  created_at: string;
  last_success_at: string | null;
  last_error: string;
  is_this_device: boolean;
}

/** /api/notifications/settings/: master switches plus what this browser needs for push. */
export interface NotificationChannels {
  in_app: boolean;
  push: boolean;
  email: boolean;
  sound: boolean;
  push_available: boolean;
  vapid_public_key: string;
  devices: PushDevice[];
  categories: Record<NotificationCategory, string>;
}

export interface NotificationPref {
  event: string;
  label: string;
  category: NotificationCategory;
  important: boolean;
  in_app: boolean;
  push: boolean;
  email: boolean;
}
