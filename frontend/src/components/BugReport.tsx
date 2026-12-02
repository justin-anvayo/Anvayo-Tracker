// Bug report: totals, weekly trend, severity, project and module breakdowns, developer- and QA-wise tables.
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { Link } from "react-router-dom";
import { Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import { BUG_STATUS_META, SEVERITY_META } from "../lib/meta";
import { downloadCSV } from "../lib/time";
import type { BugReport } from "../types";
import { axis, ChartTip, CREATED, HBars, Kpi, Panel, RESOLVED, shortDate } from "./reportKit";
import { Avatar, Skeleton } from "./ui";

const days = (n: number | null) => (n == null ? "—" : `${n} d`);

export default function BugReportView({ q }: { q: string }) {
  const { data } = useQuery({ queryKey: ["bugs", "report", q], queryFn: () => api<BugReport>(`/api/bugs/report/?${q}`) });
  if (!data) return <div className="grid gap-4 sm:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}</div>;
  const t = data.totals;
  const trend = data.trend.map((w) => ({ ...w, label: shortDate(w.week) }));

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Reported" value={t.reported} hint={`${t.closed} verified and closed`} />
        <Kpi label="Open now" value={<Link to="/bugs?tab=list&open=1" className="hover:text-brand-700">{t.open}</Link>}
          hint={<span className={t.critical_open ? "font-semibold text-red-600" : ""}>{t.critical_open} critical · {t.overdue} overdue</span>} />
        <Kpi label="Average resolution" value={days(t.avg_resolution_days)} hint={`Reported → verified. Fix alone: ${days(t.avg_fix_days)}`} />
        <Kpi label="Reopened" value={t.reopened} hint={`${t.reopen_rate}% of bugs reported in this period came back`} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Panel title="Reported vs closed per week" className="lg:col-span-2">
          <div className="h-64">
            <ResponsiveContainer>
              <BarChart data={trend} margin={{ left: -20 }}>
                <CartesianGrid vertical={false} stroke="var(--color-slate-100)" />
                <XAxis dataKey="label" {...axis} />
                <YAxis allowDecimals={false} {...axis} />
                <Tooltip content={<ChartTip />} cursor={{ fill: "var(--color-slate-50)" }} />
                <Legend iconType="circle" wrapperStyle={{ fontSize: 12 }} />
                <Bar dataKey="reported" name="Reported" fill={CREATED} radius={[4, 4, 0, 0]} />
                <Bar dataKey="closed" name="Closed" fill={RESOLVED} radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </Panel>
        <Panel title="Open by severity">
          <HBars rows={data.by_severity.map((s) => ({ key: s.key, label: SEVERITY_META[s.key].label, value: s.open, display: String(s.open), color: SEVERITY_META[s.key].color }))} />
          <h4 className="mb-3 mt-6 text-sm font-semibold">Where they stand</h4>
          <HBars rows={data.by_status.filter((s) => s.count).map((s) => ({ key: s.key, label: BUG_STATUS_META[s.key].short, value: s.count, display: String(s.count), color: BUG_STATUS_META[s.key].color }))} />
        </Panel>
      </div>

      <Panel title="Developers" action={
        <button className="btn-secondary h-8 px-3 text-xs" onClick={() => downloadCSV(`bugs-by-developer-${data.range.from}-${data.range.to}.csv`, [
          ["Developer", "Assigned", "Fixed", "Verified", "Reopened", "Open now", "Avg days to fix"],
          ...data.by_developer.map((r) => [r.user.full_name, r.assigned, r.fixed, r.verified, r.reopened, r.open, r.avg_fix_days]),
        ])}><Download size={14} /> CSV</button>
      }>
        <PeopleTable cols={["Assigned", "Fixed", "Verified", "Reopened", "Open now", "Avg fix"]}
          rows={data.by_developer.map((r) => ({ user: r.user, cells: [r.assigned, r.fixed, r.verified, r.reopened, r.open, days(r.avg_fix_days)], warn: r.reopened > 0 ? 3 : -1 }))}
          link={(id) => `/bugs?tab=list&assignee=${id}`} empty="No bugs assigned to developers in this period." />
      </Panel>

      <Panel title="QA engineers">
        <PeopleTable cols={["Reported", "Verified", "Reopened", "Not a bug", "Waiting to test"]}
          rows={data.by_qa.map((r) => ({ user: r.user, cells: [r.reported, r.verified, r.reopened, r.rejected_by_dev, r.waiting], warn: -1 }))}
          link={(id) => `/bugs?tab=list&qa=${id}`} empty="No QA activity in this period." />
      </Panel>

      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="By project">
          <Breakdown rows={data.by_project.map((p) => ({ ...p, label: <span className="flex items-center gap-2"><span className="h-2 w-2 rounded-full" style={{ background: p.color }} />{p.name}</span> }))} />
        </Panel>
        <Panel title="By module">
          <Breakdown rows={data.by_module.map((m) => ({ key: `${m.project}-${m.module}`, label: <span><span className="text-slate-400">{m.project} · </span>{m.module}</span>, ...m }))} />
        </Panel>
      </div>
    </div>
  );
}

function PeopleTable({ cols, rows, link, empty }: {
  cols: string[]; rows: { user: { id: number; full_name: string; email: string; photo: string | null }; cells: (number | string)[]; warn: number }[];
  link: (id: number) => string; empty: string;
}) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <div className="-mx-5 overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-slate-100"><tr><th className="th pl-5">Person</th>{cols.map((c) => <th key={c} className="th text-right">{c}</th>)}</tr></thead>
        <tbody className="divide-y divide-slate-100">
          {rows.map((r) => (
            <tr key={r.user.id} className="hover:bg-slate-50/60">
              <td className="td pl-5"><Link to={link(r.user.id)} className="flex items-center gap-2 font-medium hover:text-brand-700"><Avatar user={r.user} size={26} />{r.user.full_name}</Link></td>
              {r.cells.map((c, i) => <td key={i} className={`td text-right tabular-nums ${i === r.warn ? "font-semibold text-orange-600" : ""}`}>{c}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Breakdown({ rows }: { rows: { key: string; label: React.ReactNode; reported: number; closed: number; open: number; critical_open: number }[] }) {
  if (!rows.length) return <p className="py-6 text-center text-sm text-slate-500">No bugs in this period.</p>;
  return (
    <table className="w-full text-sm">
      <thead className="border-b border-slate-100"><tr><th className="th pl-0">Name</th><th className="th text-right">Reported</th><th className="th text-right">Closed</th><th className="th text-right">Open</th><th className="th text-right">Critical</th></tr></thead>
      <tbody className="divide-y divide-slate-100">
        {rows.map((r) => (
          <tr key={r.key}>
            <td className="td pl-0">{r.label}</td>
            <td className="td text-right tabular-nums">{r.reported}</td>
            <td className="td text-right tabular-nums">{r.closed}</td>
            <td className="td text-right tabular-nums">{r.open}</td>
            <td className={`td text-right tabular-nums ${r.critical_open ? "font-semibold text-red-600" : "text-slate-400"}`}>{r.critical_open}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
