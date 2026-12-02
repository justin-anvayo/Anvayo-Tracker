// Display metadata for issue fields: labels, colors, chart colors.
import type { BugEnvironment, BugPlatform, BugState, IssueStatus, IssueType, ProjectState, Severity } from "../types";

export const STATUS_META: Record<IssueStatus, { label: string; chip: string; dot: string; color: string }> = {
  backlog: { label: "Backlog", chip: "bg-slate-100 text-slate-500", dot: "bg-slate-300", color: "#cbd5e1" },
  todo: { label: "To Do", chip: "bg-slate-100 text-slate-700", dot: "bg-slate-400", color: "#94a3b8" },
  in_progress: { label: "In Progress", chip: "bg-blue-50 text-blue-700 ring-1 ring-blue-200", dot: "bg-blue-500", color: "#3b82f6" },
  in_review: { label: "In Review", chip: "bg-violet-50 text-violet-700 ring-1 ring-violet-200", dot: "bg-violet-500", color: "#8b5cf6" },
  blocked: { label: "Blocked", chip: "bg-red-50 text-red-700 ring-1 ring-red-200", dot: "bg-red-500", color: "#ef4444" },
  done: { label: "Completed", chip: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200", dot: "bg-emerald-500", color: "#10b981" },
  cancelled: { label: "Cancelled", chip: "bg-slate-100 text-slate-400 line-through", dot: "bg-slate-300", color: "#e2e8f0" },
};
export const STATUS_ORDER: IssueStatus[] = ["backlog", "todo", "in_progress", "in_review", "blocked", "done", "cancelled"];
export const CLOSED: IssueStatus[] = ["done", "cancelled"];
export const OPEN_STATUSES = STATUS_ORDER.filter((s) => !CLOSED.includes(s));
export const isClosed = (s: IssueStatus) => CLOSED.includes(s);

export const BUG_STATUS_META: Record<BugState, { label: string; short: string; chip: string; dot: string; color: string }> = {
  open: { label: "Open", short: "Open", chip: "bg-slate-100 text-slate-700", dot: "bg-slate-400", color: "#94a3b8" },
  assigned: { label: "Assigned", short: "Assigned", chip: "bg-sky-50 text-sky-700 ring-1 ring-sky-200", dot: "bg-sky-500", color: "#0ea5e9" },
  in_progress: { label: "In Progress", short: "In progress", chip: "bg-blue-50 text-blue-700 ring-1 ring-blue-200", dot: "bg-blue-500", color: "#3b82f6" },
  fixed: { label: "Fixed – Ready for QA", short: "Ready for QA", chip: "bg-violet-50 text-violet-700 ring-1 ring-violet-200", dot: "bg-violet-500", color: "#8b5cf6" },
  under_qa: { label: "Under QA Testing", short: "In QA", chip: "bg-fuchsia-50 text-fuchsia-700 ring-1 ring-fuchsia-200", dot: "bg-fuchsia-500", color: "#d946ef" },
  verified: { label: "Verified – Closed", short: "Verified", chip: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200", dot: "bg-emerald-500", color: "#10b981" },
  reopened: { label: "Reopened", short: "Reopened", chip: "bg-orange-50 text-orange-700 ring-1 ring-orange-200", dot: "bg-orange-500", color: "#f97316" },
  rejected: { label: "Rejected", short: "Rejected", chip: "bg-slate-100 text-slate-500", dot: "bg-slate-400", color: "#cbd5e1" },
  duplicate: { label: "Duplicate", short: "Duplicate", chip: "bg-slate-100 text-slate-500", dot: "bg-slate-400", color: "#cbd5e1" },
  cannot_reproduce: { label: "Cannot Reproduce", short: "Can't reproduce", chip: "bg-slate-100 text-slate-500", dot: "bg-slate-400", color: "#e2e8f0" },
};
export const BUG_STATUS_ORDER: BugState[] = ["open", "assigned", "in_progress", "fixed", "under_qa", "reopened", "verified", "rejected", "duplicate", "cannot_reproduce"];
export const BUG_OPEN: BugState[] = ["open", "assigned", "in_progress", "fixed", "under_qa", "reopened"];

export const SEVERITY_META: Record<Severity, { label: string; chip: string; color: string; hint: string }> = {
  critical: { label: "Critical", chip: "bg-red-600 text-white", color: "#dc2626", hint: "Crash, data loss, security, or blocks a key flow" },
  major: { label: "Major", chip: "bg-orange-50 text-orange-700 ring-1 ring-orange-200", color: "#f97316", hint: "Feature broken, workaround is painful" },
  minor: { label: "Minor", chip: "bg-amber-50 text-amber-700 ring-1 ring-amber-200", color: "#f59e0b", hint: "Works, but wrong or awkward" },
  trivial: { label: "Trivial", chip: "bg-slate-100 text-slate-600", color: "#94a3b8", hint: "Cosmetic: text, spacing, colour" },
};
export const SEVERITY_ORDER: Severity[] = ["critical", "major", "minor", "trivial"];

export const ENVIRONMENTS: { value: BugEnvironment; label: string }[] = [
  { value: "development", label: "Development" }, { value: "staging", label: "Staging" }, { value: "production", label: "Production" },
];
export const PLATFORMS: { value: BugPlatform; label: string }[] = [
  { value: "web", label: "Web" }, { value: "android", label: "Android" }, { value: "ios", label: "iOS" },
];

export const PROJECT_STATE_META: Record<ProjectState, { label: string; chip: string }> = {
  planning: { label: "Planning", chip: "bg-sky-50 text-sky-700 ring-1 ring-sky-200" },
  active: { label: "Active", chip: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200" },
  on_hold: { label: "On hold", chip: "bg-amber-50 text-amber-700 ring-1 ring-amber-200" },
  completed: { label: "Completed", chip: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200" },
  cancelled: { label: "Cancelled", chip: "bg-slate-100 text-slate-500" },
};

export const PRIORITY_META: Record<number, { label: string; text: string; color: string }> = {
  5: { label: "Highest", text: "text-red-600", color: "#dc2626" },
  4: { label: "High", text: "text-orange-500", color: "#f97316" },
  3: { label: "Medium", text: "text-amber-500", color: "#f59e0b" },
  2: { label: "Low", text: "text-sky-500", color: "#0ea5e9" },
  1: { label: "Lowest", text: "text-slate-400", color: "#94a3b8" },
};

export const TYPE_META: Record<IssueType, { label: string; bg: string; color: string }> = {
  task: { label: "Task", bg: "bg-sky-500", color: "#0ea5e9" },
  bug: { label: "Bug", bg: "bg-rose-500", color: "#f43f5e" },
  story: { label: "Story", bg: "bg-emerald-500", color: "#10b981" },
  epic: { label: "Epic", bg: "bg-violet-500", color: "#8b5cf6" },
};

export const PROJECT_COLORS = ["#6366f1", "#ec4899", "#14b8a6", "#f59e0b", "#3b82f6", "#8b5cf6", "#ef4444", "#22c55e"];

export function isOverdue(due: string | null, status: IssueStatus) {
  return !!due && !isClosed(status) && new Date(due + "T23:59:59") < new Date();
}

/** "3h", "1.5h", "—" */
export const fmtHours = (h: number | string | null | undefined) => {
  const n = Number(h ?? 0);
  return n ? `${Math.round(n * 10) / 10}h` : "—";
};

export const fmtBytes = (n: number) =>
  n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1048576).toFixed(1)} MB`;
