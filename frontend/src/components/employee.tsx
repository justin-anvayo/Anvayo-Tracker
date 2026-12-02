import { EmployeeStatus, STATUSES } from "../types";

/** Status and account chips shared by the directory, profile and form. */

export const EMP_STATUS_DOT: Record<EmployeeStatus, string> = {
  active: "bg-emerald-500", on_leave: "bg-sky-500", notice: "bg-amber-500", resigned: "bg-slate-400",
};

const STATUS_CHIP: Record<EmployeeStatus, string> = {
  active: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200",
  on_leave: "bg-sky-50 text-sky-700 ring-1 ring-sky-200",
  notice: "bg-amber-50 text-amber-700 ring-1 ring-amber-200",
  resigned: "bg-slate-100 text-slate-600",
};

export const empStatusOptions = () =>
  STATUSES.map((s) => ({ value: s.value, label: s.label, icon: <span className={`h-2.5 w-2.5 rounded-full ${EMP_STATUS_DOT[s.value]}`} /> }));

export function EmpStatusChip({ status }: { status: EmployeeStatus }) {
  return (
    <span className={`chip whitespace-nowrap ${STATUS_CHIP[status]}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${EMP_STATUS_DOT[status]}`} />
      {STATUSES.find((s) => s.value === status)?.label}
    </span>
  );
}

const ACCOUNT = {
  invited: { label: "Invite pending", cls: "bg-violet-50 text-violet-700 ring-1 ring-violet-200" },
  active: { label: "Login active", cls: "bg-slate-100 text-slate-600" },
  disabled: { label: "Login disabled", cls: "bg-slate-100 text-slate-500" },
};

export function AccountChip({ status }: { status: keyof typeof ACCOUNT }) {
  const a = ACCOUNT[status];
  return <span className={`chip whitespace-nowrap ${a.cls}`}>{a.label}</span>;
}

export const years = (n: number) => (n < 1 ? `${Math.round(n * 12)} mo` : `${n} yr${n === 1 ? "" : "s"}`);
