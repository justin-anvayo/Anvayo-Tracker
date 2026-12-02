// Option lists for <Select>, with avatars, colour dots and icons.
import { CircleDashed } from "lucide-react";
import { BUG_STATUS_META, BUG_STATUS_ORDER, ENVIRONMENTS, PLATFORMS, PRIORITY_META, SEVERITY_META, SEVERITY_ORDER, STATUS_META, STATUS_ORDER, TYPE_META } from "../lib/meta";
import type { BugState, Department, IssueStatus, IssueType, Project, UserMini } from "../types";
import type { Option } from "./Select";
import { Avatar, PriorityIcon, TypeIcon } from "./ui";

const Dot = ({ color, className = "" }: { color?: string; className?: string }) => (
  <span className={`h-2.5 w-2.5 rounded-full ${className}`} style={color ? { background: color } : undefined} />
);

export const anyOption = (label: string): Option => ({ value: "", label, icon: <CircleDashed size={16} className="text-slate-400" /> });

export const projectOptions = (projects: Project[] = []): Option[] =>
  projects.map((p) => ({
    value: String(p.id), label: p.name, hint: p.key,
    icon: <span className="flex h-5 w-5 items-center justify-center rounded text-[9px] font-bold text-white" style={{ background: p.color }}>{p.key.slice(0, 2)}</span>,
  }));

export const peopleOptions = (people: UserMini[] = []): Option[] =>
  people.map((p) => ({ value: String(p.id), label: p.full_name, hint: p.email, icon: <Avatar user={p} size={22} /> }));

export const unassignedOption: Option = { value: "", label: "Unassigned", icon: <Avatar size={22} /> };

export const statusOptions = (statuses: IssueStatus[] = STATUS_ORDER): Option[] =>
  statuses.map((s: IssueStatus) => ({ value: s, label: STATUS_META[s].label, icon: <Dot className={STATUS_META[s].dot} /> }));

export const typeOptions = (withBug = true): Option[] =>
  (Object.keys(TYPE_META) as IssueType[]).filter((t) => withBug || t !== "bug")
    .map((t) => ({ value: t, label: TYPE_META[t].label, icon: <TypeIcon type={t} /> }));

export const moduleOptions = (modules: { id: number; name: string }[] = []): Option[] =>
  modules.map((m) => ({ value: String(m.id), label: m.name, icon: <Dot className="bg-slate-300" /> }));

export const bugStatusOptions = (states: BugState[] = BUG_STATUS_ORDER): Option[] =>
  states.map((s) => ({ value: s, label: BUG_STATUS_META[s].label, icon: <Dot className={BUG_STATUS_META[s].dot} /> }));

export const severityOptions = (): Option[] =>
  SEVERITY_ORDER.map((s) => ({ value: s, label: SEVERITY_META[s].label, hint: SEVERITY_META[s].hint, icon: <Dot color={SEVERITY_META[s].color} /> }));

export const environmentOptions = (): Option[] => ENVIRONMENTS.map((e) => ({ value: e.value, label: e.label }));
export const platformOptions = (): Option[] => PLATFORMS.map((e) => ({ value: e.value, label: e.label }));

export const priorityOptions = (): Option[] =>
  [5, 4, 3, 2, 1].map((p) => ({ value: String(p), label: PRIORITY_META[p].label, icon: <PriorityIcon priority={p} /> }));

const DEPT_COLORS = ["#6366f1", "#ec4899", "#14b8a6", "#f59e0b", "#0ea5e9", "#8b5cf6"];
export const departmentOptions = (departments: Department[] = []): Option[] =>
  departments.map((d, i) => ({
    value: String(d.id), label: d.name, hint: `${d.employee_count} employee${d.employee_count === 1 ? "" : "s"}`,
    icon: <Dot color={DEPT_COLORS[i % DEPT_COLORS.length]} />,
  }));
