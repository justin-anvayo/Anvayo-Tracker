// Super Admin dashboard: the whole company on one page. Every number opens the report or list behind it.
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, Briefcase, Bug as BugIcon, Building2, ChevronRight, Clock, ListChecks, Palmtree, Users } from "lucide-react";
import { ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import { useAuth } from "../auth";
import { axis, ChartTip, HBars, shortDate } from "../components/reportKit";
import Select from "../components/Select";
import { Avatar, PageHeader, Skeleton } from "../components/ui";
import { fmtMinutes, weekLabel } from "../lib/time";
import type { CompanyOverview as Data } from "../types";
import { formatDate } from "../util";
import { SERIES, Schedule } from "./Reports";

const PERIODS = [
  { value: "7", label: "Last 7 days", preset: "7" },
  { value: "30", label: "Last 30 days", preset: "30" },
  { value: "90", label: "Last 90 days", preset: "90" },
  { value: "365", label: "Last 12 months", preset: "custom" },
];

type Tone = "default" | "bad" | "warn" | "good";
const TONE: Record<Tone, string> = { default: "", bad: "text-red-600", warn: "text-amber-600", good: "text-emerald-600" };

function Stat({ label, value, hint, to, tone = "default" }: { label: string; value: ReactNode; hint?: ReactNode; to?: string; tone?: Tone }) {
  const body = (
    <>
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className={`mt-0.5 text-2xl font-bold tracking-tight tabular-nums ${TONE[tone]}`}>{value}</p>
      {hint && <p className="mt-0.5 text-xs text-slate-500">{hint}</p>}
    </>
  );
  return to ? <Link to={to} className="group rounded-xl p-3 transition hover:bg-slate-50">{body}</Link> : <div className="p-3">{body}</div>;
}

function Section({ title, icon, to, children }: { title: string; icon: ReactNode; to?: string; children: ReactNode }) {
  return (
    <section className="card p-4">
      <div className="mb-1 flex items-center justify-between px-1">
        <h2 className="flex items-center gap-2 font-semibold"><span className="text-brand-600">{icon}</span>{title}</h2>
        {to && <Link to={to} className="flex items-center text-xs font-semibold text-brand-600 hover:underline">Report <ChevronRight size={14} /></Link>}
      </div>
      {children}
    </section>
  );
}

/** A proportional strip for parts of one whole, with a legend that carries the numbers. */
function Strip({ parts }: { parts: { label: string; value: number; color: string; to?: string }[] }) {
  const total = parts.reduce((s, p) => s + p.value, 0);
  if (!total) return null;
  return (
    <div className="px-3 pb-2">
      <div className="flex h-2.5 gap-0.5 overflow-hidden rounded-full" role="img" aria-label={parts.map((p) => `${p.label} ${p.value}`).join(", ")}>
        {parts.filter((p) => p.value).map((p) => <div key={p.label} style={{ width: `${(p.value / total) * 100}%`, background: p.color }} title={`${p.label}: ${p.value}`} />)}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600">
        {parts.map((p) => (
          <li key={p.label} className="flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: p.color }} />
            {p.to ? <Link to={p.to} className="hover:underline">{p.label}</Link> : p.label} <b className="tabular-nums text-slate-900">{p.value}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function CompanyOverview() {
  const [days, setDays] = useState("30");
  const { data } = useQuery({ queryKey: ["overview", days], queryFn: () => api<Data>(`/api/reports/overview/?days=${days}`), placeholderData: (p) => p });
  const { user } = useAuth();
  const allowed = user?.permissions.reports ?? [];
  const period = PERIODS.find((p) => p.value === days)!;
  // Links into reports carry the same period. No link when this person can't open that report.
  const r = (tab: string, extra = ""): string | undefined => {
    if (!allowed.includes(tab as never)) return undefined;
    const range = period.preset === "custom" && data ? `&preset=custom&from=${data.period.from}&to=${data.period.to}` : `&preset=${period.preset}`;
    return `/reports?tab=${tab}${range}${extra}`;
  };

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Company overview" subtitle="People, delivery, quality, leave and time across the whole company."
        actions={<div className="w-44"><Select aria-label="Period" value={days} onChange={setDays} options={PERIODS} /></div>} />
      {!data ? (
        <div className="grid gap-6 lg:grid-cols-2">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-56 rounded-2xl" />)}</div>
      ) : (
        <Body data={data} r={r} periodLabel={period.label.toLowerCase()} />
      )}
    </div>
  );
}

function Body({ data, r, periodLabel }: { data: Data; r: (tab: string, extra?: string) => string | undefined; periodLabel: string }) {
  const { employees: e, projects: p, tasks: t, qa, leave_time: lt } = data;
  const lw = lt.last_week;
  const trend = data.trend.map((w) => ({ ...w, label: shortDate(w.week) }));
  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Employees" icon={<Users size={17} />} to={r("employees")}>
          <div className="grid grid-cols-2 sm:grid-cols-3">
            <Stat label="Total employees" value={e.total} hint={`${e.notice} serving notice`} to={r("employees")} />
            <Stat label="Active" value={e.active} hint={e.long_leave ? `${e.long_leave} on long leave` : undefined} to={r("employees", "&status=active")} />
            <Stat label="On leave today" value={e.on_leave_today} to="/leave?tab=calendar" />
            <Stat label="New joiners" value={e.joined} hint={periodLabel} tone={e.joined ? "good" : "default"} to={r("joiners_leavers")} />
            <Stat label="Resignations" value={e.resigned} hint={`${e.left} left · ${periodLabel}`} tone={e.resigned ? "warn" : "default"} to={r("joiners_leavers")} />
          </div>
          <div className="mt-2 border-t border-slate-100 px-3 pt-4">
            <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-slate-400"><Building2 size={13} /> By department</p>
            <HBars rows={e.by_department.slice(0, 8).map((d) => ({ key: d.id, label: r("employees") ? <Link to={r("employees", `&department=${d.id}`)!} className="hover:underline">{d.name}</Link> : d.name, value: d.count, display: String(d.count) }))} />
          </div>
        </Section>

        <Section title="Projects" icon={<Briefcase size={17} />} to={r("projects")}>
          <div className="grid grid-cols-2 sm:grid-cols-4">
            <Stat label="Active" value={p.active} hint={`${p.planning} planning · ${p.on_hold} on hold`} to="/projects" />
            <Stat label="Completed" value={p.completed} to={r("projects", "&status=completed")} />
            <Stat label="Delayed" value={p.delayed} hint={p.at_risk ? `${p.at_risk} more at risk` : "past target date"} tone={p.delayed ? "bad" : "default"} to={r("projects", "&status=delayed")} />
            <Stat label="Overall progress" value={`${p.progress}%`} hint="unfinished projects" />
          </div>
          <div className="px-3"><div className="h-2 rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand-500" style={{ width: `${p.progress}%` }} /></div></div>
          {p.attention.length > 0 && (
            <ul className="mt-3 divide-y divide-slate-100 border-t border-slate-100">
              {p.attention.map((x) => (
                <li key={x.id}>
                  <Link to={`/projects/${x.id}`} className="flex items-center gap-3 px-3 py-2.5 text-sm hover:bg-slate-50">
                    <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ background: x.color }} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{x.name}</span>
                      <span className="block text-xs text-slate-500">
                        {x.progress}% done{x.elapsed != null && ` · ${x.elapsed}% of time used`}{x.target_date && ` · target ${formatDate(x.target_date)}`}{x.overdue ? ` · ${x.overdue} overdue` : ""}
                      </span>
                    </span>
                    <Schedule value={x.schedule} />
                    {x.days_late != null && <span className="w-14 text-right text-xs font-semibold text-red-600">{x.days_late} d late</span>}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Tasks" icon={<ListChecks size={17} />} to={r("tasks")}>
          <div className="grid grid-cols-3">
            <Stat label="Total tasks" value={t.total} hint={`${t.created_period} created ${periodLabel}`} to={r("tasks", "&show=created")} />
            <Stat label="Completed" value={t.completed} hint={`${t.completed_period} ${periodLabel}`} tone="good" to={r("tasks")} />
            <Stat label="Overdue" value={t.overdue} tone={t.overdue ? "bad" : "default"} to={r("tasks", "&show=overdue")} />
          </div>
          <Strip parts={[
            { label: "Pending", value: t.pending, color: SERIES[0], to: r("tasks", "&show=open") },
            { label: "In progress", value: t.in_progress, color: SERIES[1], to: r("workload") },
            { label: "In review", value: t.in_review, color: SERIES[2], to: r("workload") },
            { label: "Blocked", value: t.blocked, color: SERIES[3], to: r("workload") },
          ]} />
          <p className="px-3 text-xs text-slate-400">Open tasks by stage. Tasks and stories; bugs are counted under QA.</p>
        </Section>

        <Section title="QA" icon={<BugIcon size={17} />} to={r("bugs")}>
          <div className="grid grid-cols-2 sm:grid-cols-4">
            <Stat label="Total reported" value={qa.total} hint={`${qa.reported_period} ${periodLabel}`} to={r("bugs")} />
            <Stat label="Critical open" value={qa.critical} tone={qa.critical ? "bad" : "default"} to={r("bugs", "&show=open")} />
            <Stat label="Open" value={qa.open} hint={qa.unassigned ? `${qa.unassigned} not assigned` : undefined} to={r("bugs", "&show=open")} />
            <Stat label="Closed" value={qa.closed} hint={`${qa.closed_period} ${periodLabel} · ${qa.dismissed} rejected/dup.`} tone="good" to={r("bugs", "&show=closed")} />
          </div>
          <Strip parts={[
            { label: "With developers", value: qa.with_developers - qa.reopened, color: SERIES[0], to: r("workload") },
            { label: "Reopened", value: qa.reopened, color: SERIES[3], to: r("bugs", "&show=open") },
            { label: "Waiting for QA", value: qa.waiting_qa, color: SERIES[1], to: r("qa") },
            { label: "Not assigned", value: qa.unassigned, color: SERIES[2], to: "/bugs" },
          ]} />
          <p className="px-3 text-xs text-slate-400">Open bugs by where they are now.</p>
        </Section>

        <Section title="Leave" icon={<Palmtree size={17} />} to={r("leave")}>
          <div className="grid grid-cols-3">
            <Stat label="Pending approvals" value={lt.leave_pending} tone={lt.leave_oldest_days && lt.leave_oldest_days >= 3 ? "warn" : "default"}
              hint={lt.leave_oldest_days != null ? `oldest ${lt.leave_oldest_days} day${lt.leave_oldest_days === 1 ? "" : "s"}` : "all clear"} to="/leave?tab=approvals" />
            <Stat label="Approved leave" value={lt.leave_approved} hint={`${lt.leave_approved_days} days ${periodLabel}`} to={r("leave", "&status=approved")} />
            <Stat label="Away today" value={lt.away_count} to="/leave?tab=calendar" />
          </div>
          {lt.away_today.length > 0 && (
            <ul className="mt-1 grid gap-1 border-t border-slate-100 px-1 pt-3 sm:grid-cols-2">
              {lt.away_today.map((a) => (
                <li key={a.user.id} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm">
                  <Avatar user={a.user} size={26} />
                  <span className="min-w-0 flex-1 truncate">{a.user.full_name}</span>
                  <span className="flex items-center gap-1 text-xs text-slate-500"><span className="h-2 w-2 rounded-full" style={{ background: a.color }} />{a.half_day ? "½ " : ""}{a.type} · until {formatDate(a.until)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Timesheets" icon={<Clock size={17} />} to={r("time")}>
          <div className="grid grid-cols-3">
            <Stat label="Pending approval" value={lt.timesheets_pending} tone={lt.timesheets_pending ? "warn" : "default"} to="/time?tab=approvals" />
            <Stat label="Approved" value={lt.timesheets_approved_period} hint={periodLabel} to={r("time")} />
            <Stat label="Hours logged" value={fmtMinutes(lt.hours_period)} hint={periodLabel} to={r("time")} />
          </div>
          <div className="mt-1 border-t border-slate-100 pt-3">
            <p className="px-3 pb-2 text-xs font-semibold uppercase tracking-wider text-slate-400">Last week · {weekLabel(lw.week_start)}</p>
            <Strip parts={[
              { label: "Approved", value: lw.approved, color: SERIES[2] },
              { label: "Waiting", value: lw.submitted, color: SERIES[0], to: "/time?tab=approvals" },
              { label: "Returned", value: lw.returned, color: SERIES[1] },
              { label: "Not submitted", value: lw.not_submitted, color: SERIES[3], to: r("time") },
            ]} />
            {lw.not_submitted > 0 && (
              <p className="flex items-center gap-1.5 px-3 text-xs text-amber-700"><AlertTriangle size={13} /> {lw.not_submitted} of {lw.expected} people haven't handed in last week. Some may have been on leave all week.</p>
            )}
          </div>
        </Section>
      </div>

      <section className="card p-5">
        <h2 className="mb-1 font-semibold">Last 12 weeks</h2>
        <p className="mb-4 text-xs text-slate-500">Tasks completed, bugs reported and bugs closed per week.</p>
        <ResponsiveContainer width="100%" height={260}>
          <LineChart data={trend} margin={{ left: -16, right: 8 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-slate-200)" vertical={false} />
            <XAxis dataKey="label" {...axis} />
            <YAxis {...axis} allowDecimals={false} />
            <Tooltip cursor={{ stroke: "var(--color-slate-300)" }} content={<ChartTip />} />
            <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
            <Line dataKey="tasks_done" name="Tasks completed" stroke={SERIES[0]} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5, stroke: "var(--color-surface)", strokeWidth: 2 }} />
            <Line dataKey="bugs_reported" name="Bugs reported" stroke={SERIES[1]} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5, stroke: "var(--color-surface)", strokeWidth: 2 }} />
            <Line dataKey="bugs_closed" name="Bugs closed" stroke={SERIES[2]} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5, stroke: "var(--color-surface)", strokeWidth: 2 }} />
          </LineChart>
        </ResponsiveContainer>
      </section>
    </div>
  );
}
