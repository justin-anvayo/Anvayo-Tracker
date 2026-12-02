import type { Role } from "../types";
import { ROLES } from "../types";

export const ROLE_STYLE: Record<Role, { chip: string; dot: string }> = {
  super_admin: { chip: "bg-rose-50 text-rose-700 ring-1 ring-rose-200", dot: "bg-rose-500" },
  hr: { chip: "bg-pink-50 text-pink-700 ring-1 ring-pink-200", dot: "bg-pink-500" },
  project_admin: { chip: "bg-violet-50 text-violet-700 ring-1 ring-violet-200", dot: "bg-violet-500" },
  manager: { chip: "bg-indigo-50 text-indigo-700 ring-1 ring-indigo-200", dot: "bg-indigo-500" },
  qa: { chip: "bg-amber-50 text-amber-700 ring-1 ring-amber-200", dot: "bg-amber-500" },
  developer: { chip: "bg-sky-50 text-sky-700 ring-1 ring-sky-200", dot: "bg-sky-500" },
  viewer: { chip: "bg-slate-100 text-slate-600 ring-1 ring-slate-200", dot: "bg-slate-400" },
};

/** One-line summary of what each role can do; shown in role pickers and the user menu. */
export const ROLE_HINTS: Record<Role, string> = {
  super_admin: "Full access to everything",
  hr: "Employees, departments, leave policies and holidays",
  project_admin: "Creates and runs all projects and their members",
  manager: "Assigns team work, approves reports' time and leave",
  qa: "Files and assigns bugs, verifies fixes",
  developer: "Works on assigned tasks, logs time, applies for leave",
  viewer: "Read-only access to their projects",
};

export function RoleBadge({ role, dot = false }: { role: Role; dot?: boolean }) {
  const s = ROLE_STYLE[role];
  if (dot) return <span className={`h-2.5 w-2.5 rounded-full ${s.dot}`} />;
  return <span className={`chip ${s.chip}`}>{ROLES.find((r) => r.value === role)?.label}</span>;
}
