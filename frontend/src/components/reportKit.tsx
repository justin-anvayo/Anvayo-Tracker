// Building blocks shared by report pages: KPI tiles, panels, horizontal bars and chart tooltips.
import { ReactNode } from "react";
import { fromISODate } from "../lib/time";

export const CREATED = "#8c5db4";
export const RESOLVED = "#10b981";

export const shortDate = (iso: string) => fromISODate(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" });
export const hours = (m: number) => Math.round((m / 60) * 10) / 10;

export function Kpi({ label, value, hint }: { label: string; value: ReactNode; hint?: ReactNode }) {
  return (
    <div className="card p-4">
      <p className="text-sm font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-2xl font-bold tracking-tight">{value}</p>
      {hint && <p className="text-xs text-slate-500">{hint}</p>}
    </div>
  );
}

export function Panel({ title, children, className = "", action }: { title: string; children: ReactNode; className?: string; action?: ReactNode }) {
  return (
    <section className={`card p-5 ${className}`}>
      <div className="mb-4 flex items-center justify-between"><h3 className="font-semibold">{title}</h3>{action}</div>
      {children}
    </section>
  );
}

export function HBars({ rows }: { rows: { key: string | number; label: ReactNode; value: number; display: string; color?: string }[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-500">No data for this period.</p>;
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.key} className="flex items-center gap-3 text-sm">
          <span className="w-36 shrink-0 truncate text-slate-600">{r.label}</span>
          <div className="h-2.5 flex-1 rounded-full bg-slate-100">
            <div className="h-full rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: r.color ?? CREATED }} />
          </div>
          <span className="w-16 shrink-0 text-right font-semibold">{r.display}</span>
        </li>
      ))}
    </ul>
  );
}

export const axis = { tickLine: false, axisLine: false, tick: { fontSize: 12, fill: "var(--color-slate-500)" } } as const;
export function ChartTip({ active, payload, label, fmt }: { active?: boolean; payload?: { name: string; value: number; color: string }[]; label?: string; fmt?: (v: number) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-slate-200 bg-surface px-3 py-2 text-sm shadow-lg">
      <p className="mb-1 font-semibold">{label}</p>
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-slate-600">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />{p.name}
          <span className="ml-auto pl-4 font-semibold text-slate-900">{fmt ? fmt(p.value) : p.value}</span>
        </p>
      ))}
    </div>
  );
}

