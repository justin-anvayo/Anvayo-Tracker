// Small shared UI building blocks.
import { Bookmark, Bug, CheckSquare, ChevronDown, ChevronsDown, ChevronsUp, ChevronUp, Equal, X, Zap } from "lucide-react";
import { ReactNode, useEffect } from "react";
import { BUG_STATUS_META, isOverdue, PRIORITY_META, SEVERITY_META, STATUS_META, TYPE_META } from "../lib/meta";
import type { BugState, IssueStatus, IssueType, Severity, UserMini } from "../types";
import { formatDate } from "../util";

const AVATAR_COLORS = ["bg-indigo-500", "bg-pink-500", "bg-teal-500", "bg-amber-500", "bg-sky-500", "bg-violet-500", "bg-rose-500", "bg-emerald-500"];

export function initials(name?: string | null) {
  return (name ?? "?").split(" ").map((p) => p[0]).slice(0, 2).join("").toUpperCase();
}

export function Avatar({ user, name, photo, size = 32, ring = false }: {
  user?: UserMini | null; name?: string | null; photo?: string | null; size?: number; ring?: boolean;
}) {
  const label = user?.full_name ?? name ?? "Unassigned";
  const src = user?.photo ?? photo;
  const color = AVATAR_COLORS[(label.charCodeAt(0) + label.length) % AVATAR_COLORS.length];
  const cls = `inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full font-semibold text-white ${ring ? "ring-2 ring-surface" : ""}`;
  const style = { width: size, height: size, fontSize: size * 0.38 };
  if (!user && !name) {
    return <span title="Unassigned" style={style} className={`${cls} border-2 border-dashed border-slate-300 bg-slate-50 text-slate-400`}>?</span>;
  }
  return src ? (
    <img src={src} alt={label} title={label} style={style} className={`${cls} object-cover`} />
  ) : (
    <span title={label} style={style} className={`${cls} ${color}`}>{initials(label)}</span>
  );
}

export function TypeIcon({ type, size = 16 }: { type: IssueType; size?: number }) {
  const Icon = { task: CheckSquare, bug: Bug, story: Bookmark, epic: Zap }[type];
  return (
    <span title={TYPE_META[type].label} className={`inline-flex shrink-0 items-center justify-center rounded ${TYPE_META[type].bg}`} style={{ width: size, height: size }}>
      <Icon size={size * 0.7} className="text-white" strokeWidth={2.5} />
    </span>
  );
}

export function PriorityIcon({ priority, size = 16 }: { priority: number; size?: number }) {
  const Icon = { 5: ChevronsUp, 4: ChevronUp, 3: Equal, 2: ChevronDown, 1: ChevronsDown }[priority] ?? Equal;
  const meta = PRIORITY_META[priority];
  return <Icon size={size} strokeWidth={2.75} className={meta?.text} aria-label={meta?.label}><title>{meta?.label}</title></Icon>;
}

export function StatusChip({ status }: { status: IssueStatus }) {
  const m = STATUS_META[status];
  return <span className={`chip ${m.chip}`}><span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />{m.label}</span>;
}

export function BugStatusChip({ status, short = false }: { status: BugState; short?: boolean }) {
  const m = BUG_STATUS_META[status];
  return <span className={`chip whitespace-nowrap ${m.chip}`}><span className={`h-1.5 w-1.5 rounded-full ${m.dot}`} />{short ? m.short : m.label}</span>;
}

export function SeverityChip({ severity }: { severity: Severity }) {
  const m = SEVERITY_META[severity];
  return <span className={`chip whitespace-nowrap ${m.chip}`} title={m.hint}>{m.label}</span>;
}

/** Thin bar; `value` is 0–100. */
export function ProgressBar({ value, color, className = "w-20" }: { value: number; color?: string; className?: string }) {
  return (
    <span className={`inline-block h-1.5 overflow-hidden rounded-full bg-slate-200 align-middle ${className}`}>
      <span className={`block h-full rounded-full ${color ? "" : value >= 100 ? "bg-emerald-500" : "bg-brand-500"}`}
        style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: color }} />
    </span>
  );
}

export function DueDate({ due, status }: { due: string | null; status: IssueStatus }) {
  if (!due) return <span className="text-slate-400">—</span>;
  const late = isOverdue(due, status);
  return <span className={late ? "font-medium text-red-600" : "text-slate-600"}>{formatDate(due)}{late && " · overdue"}</span>;
}

export function PageHeader({ title, subtitle, actions, icon }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; icon?: ReactNode }) {
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div className="flex items-center gap-3">
        {icon}
        <div>
          {typeof title === "string" ? <h1 className="text-2xl font-bold tracking-tight text-slate-900">{title}</h1> : title}
          {subtitle && <p className={`${typeof title === "string" ? "mt-0.5" : "mt-2"} text-sm text-slate-500`}>{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function EmptyState({ icon, title, text, action }: { icon: ReactNode; title: string; text?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-brand-50 text-brand-600">{icon}</div>
      <h3 className="font-semibold text-slate-900">{title}</h3>
      {text && <p className="mt-1 max-w-sm text-sm text-slate-500">{text}</p>}
      {action && <div className="mt-5">{action}</div>}
    </div>
  );
}

export function Skeleton({ className = "" }: { className?: string }) {
  return <div className={`animate-pulse rounded-lg bg-slate-200/70 ${className}`} />;
}

export function Modal({ open, onClose, title, children, width = "max-w-lg" }: {
  open: boolean; onClose: () => void; title: string; children: ReactNode; width?: string;
}) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 backdrop-blur-sm sm:pt-[10vh]" onMouseDown={onClose}>
      <div role="dialog" aria-modal="true" aria-label={title} className={`card w-full ${width} animate-fade-in`} onMouseDown={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-slate-100 px-6 py-4">
          <h2 className="text-lg font-semibold">{title}</h2>
          <button onClick={onClose} className="btn-ghost h-8 w-8 p-0" aria-label="Close"><X size={18} /></button>
        </div>
        <div className="p-6">{children}</div>
      </div>
    </div>
  );
}

export function Field({ label, error, children, htmlFor }: { label: string; error?: string; children: ReactNode; htmlFor?: string }) {
  return (
    <div>
      <label className="label" htmlFor={htmlFor}>{label}</label>
      {children}
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
    </div>
  );
}
