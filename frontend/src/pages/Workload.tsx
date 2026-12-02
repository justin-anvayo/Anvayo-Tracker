import { useQuery } from "@tanstack/react-query";
import { Download, Gauge } from "lucide-react";
import { Fragment, useState } from "react";
import { Link } from "react-router-dom";
import { Pager, useClientPages } from "../components/Pager";
import { api } from "../api";
import DatePicker from "../components/DatePicker";
import { IssueStatusCell } from "../components/issues";
import { anyOption, projectOptions } from "../components/options";
import { Kpi } from "../components/reportKit";
import Select from "../components/Select";
import { Avatar, DueDate, PageHeader, PriorityIcon, Skeleton } from "../components/ui";
import { useProjects } from "../lib/queries";
import { addDaysISO, downloadCSV, todayISO } from "../lib/time";
import type { Issue, Page, Workload as WorkloadData, WorkloadRow } from "../types";

/**
 * Who has how much: open work by stage, overdue, completed in the period, and estimated vs actual hours.
 * Admins and project admins see everyone; managers and project leads see their people.
 */
export default function Workload() {
  const { data: projects } = useProjects();
  const [project, setProject] = useState("");
  const [from, setFrom] = useState(addDaysISO(todayISO(), -29));
  const [to, setTo] = useState(todayISO());
  const [open, setOpen] = useState<number | null>(null);
  const q = `from=${from}&to=${to}${project ? `&project=${project}` : ""}`;
  const { data, isLoading } = useQuery({ queryKey: ["workload", q], queryFn: () => api<WorkloadData>(`/api/workload/?${q}`) });
  const paged = useClientPages(data?.people, q);
  const max = Math.max(1, ...(data?.people.map((p) => p.open) ?? [1]));
  const t = data?.totals;
  const accuracy = t && t.completed_estimate_hours ? Math.round((t.completed_actual_hours / t.completed_estimate_hours) * 100) : null;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Workload" subtitle="Open work per person, what's late, and how estimates compare with time logged."
        icon={<span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><Gauge size={22} /></span>}
        actions={data && (
          <button className="btn-secondary" onClick={() => downloadCSV(`workload-${from}-${to}.csv`, [
            ["Person", "Open", "To do", "In progress", "Blocked", "Overdue", "Completed", "Est. open h", "Est. completed h", "Actual on completed h", "Logged h"],
            ...data.people.map((r) => [r.user.full_name, r.open, r.pending, r.in_progress, r.blocked, r.overdue, r.completed, r.open_estimate_hours, r.completed_estimate_hours, r.completed_actual_hours, r.logged_hours]),
          ])}><Download size={16} /> CSV</button>
        )} />

      <div className="card mb-6 flex flex-wrap items-end gap-3 p-3">
        <div className="w-56"><Select aria-label="Project" value={project} onChange={setProject} options={[anyOption("All projects"), ...projectOptions(projects)]} /></div>
        <div className="w-40"><DatePicker aria-label="Completed from" value={from} onChange={(v) => v && setFrom(v)} clearable={false} max={to} /></div>
        <div className="w-40"><DatePicker aria-label="Completed to" value={to} onChange={(v) => v && setTo(v)} clearable={false} min={from} max={todayISO()} /></div>
        <span className="ml-auto self-center text-xs text-slate-400">Open and overdue are as of today; completed and hours use the dates.</span>
      </div>

      <div className="mb-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Kpi label="Open" value={t?.open ?? "—"} hint={t && `${t.pending} to do · ${t.in_progress} in progress · ${t.blocked} blocked`} />
        <Kpi label="Overdue" value={<span className={t?.overdue ? "text-red-600" : ""}>{t?.overdue ?? "—"}</span>} hint="Past due and not finished" />
        <Kpi label="Completed" value={t?.completed ?? "—"} hint={t && `${t.logged_hours}h logged on issues`} />
        <Kpi label="Estimate accuracy" value={accuracy != null ? `${accuracy}%` : "—"}
          hint={t && t.completed_estimate_hours ? `${t.completed_actual_hours}h actual vs ${t.completed_estimate_hours}h estimated` : "Add estimates to tasks to see this"} />
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50/60">
              <tr>
                <th className="th">Person</th><th className="th w-1/4">Open work</th>
                <th className="th text-right">To do</th><th className="th text-right">In progress</th><th className="th text-right">Blocked</th>
                <th className="th text-right">Overdue</th><th className="th text-right">Completed</th>
                <th className="th text-right" title="Open estimate in hours">Load</th>
                <th className="th text-right" title="On issues completed in the period">Est. vs actual</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading && [0, 1, 2].map((i) => <tr key={i}><td colSpan={9} className="td"><Skeleton className="h-8" /></td></tr>)}
              {paged.rows?.map((r) => (
                <Fragment key={r.user.id}>
                  <tr className="cursor-pointer hover:bg-slate-50/60" onClick={() => setOpen(open === r.user.id ? null : r.user.id)}>
                    <td className="td">
                      <span className="flex items-center gap-2.5">
                        <Avatar user={r.user} size={30} />
                        <span><span className="block font-medium">{r.user.full_name}</span><span className="block text-xs text-slate-500">{r.designation}</span></span>
                      </span>
                    </td>
                    <td className="td"><Stack r={r} max={max} /></td>
                    <td className="td text-right tabular-nums">{r.pending}</td>
                    <td className="td text-right tabular-nums">{r.in_progress}</td>
                    <td className={`td text-right tabular-nums ${r.blocked ? "font-semibold text-red-600" : "text-slate-400"}`}>{r.blocked}</td>
                    <td className={`td text-right tabular-nums ${r.overdue ? "font-semibold text-red-600" : "text-slate-400"}`}>{r.overdue}</td>
                    <td className="td text-right tabular-nums">{r.completed}</td>
                    <td className="td text-right tabular-nums text-slate-600">{r.open_estimate_hours ? `${r.open_estimate_hours}h` : "—"}</td>
                    <td className="td text-right tabular-nums">
                      {r.completed_estimate_hours ? (
                        <span className={r.completed_actual_hours > r.completed_estimate_hours * 1.2 ? "font-semibold text-red-600" : "text-slate-700"}>
                          {r.completed_estimate_hours}h / {r.completed_actual_hours}h
                        </span>
                      ) : <span className="text-slate-400">{r.completed_actual_hours ? `— / ${r.completed_actual_hours}h` : "—"}</span>}
                    </td>
                  </tr>
                  {open === r.user.id && <tr><td colSpan={9} className="bg-slate-50/60 px-4 py-3"><PersonIssues userId={r.user.id} project={project} /></td></tr>}
                </Fragment>
              ))}
              {data?.people.length === 0 && <tr><td colSpan={9} className="td py-10 text-center text-slate-500">Nobody to show for this selection.</td></tr>}
            </tbody>
          </table>
        </div>
        <Pager {...paged.pager} noun="people" />
      </div>
      <p className="mt-3 text-xs text-slate-500">Click a person to see their open issues. Est. vs actual turns red when time logged is over 120% of the estimate.</p>
    </div>
  );
}

function Stack({ r, max }: { r: WorkloadRow; max: number }) {
  const seg = (n: number, cls: string, label: string) => n > 0 && (
    <span title={`${n} ${label}`} className={`h-full ${cls}`} style={{ width: `${(n / max) * 100}%` }} />
  );
  return (
    <span className="flex items-center gap-2">
      <span className="flex h-2.5 flex-1 overflow-hidden rounded-full bg-slate-100">
        {seg(r.pending, "bg-slate-400", "to do")}
        {seg(r.in_progress, "bg-blue-500", "in progress")}
        {seg(r.blocked, "bg-red-500", "blocked")}
      </span>
      <span className="w-6 text-right font-semibold tabular-nums">{r.open}</span>
    </span>
  );
}

function PersonIssues({ userId, project }: { userId: number; project: string }) {
  const { data } = useQuery({
    queryKey: ["issues", "person", userId, project],
    queryFn: () => api<Page<Issue>>(`/api/issues/?assignee=${userId}&open=1&ordering=due_date&page_size=50${project ? `&project=${project}` : ""}`),
  });
  if (!data) return <Skeleton className="h-10" />;
  if (!data.results.length) return <p className="text-sm text-slate-500">No open issues.</p>;
  return (
    <ul className="space-y-1">
      {data.results.map((i) => (
        <li key={i.id}>
          <Link to={`/issues/${i.id}`} className="flex items-center gap-3 rounded-lg px-2 py-1.5 text-sm hover:bg-surface">
            <span className="w-20 shrink-0 text-xs font-semibold text-slate-500">{i.bug?.code ?? i.key}</span>
            <span className="min-w-0 flex-1 truncate">{i.title}</span>
            <IssueStatusCell i={i} />
            <PriorityIcon priority={i.priority} />
            <span className="w-28 text-right text-xs"><DueDate due={i.due_date} status={i.status} /></span>
          </Link>
        </li>
      ))}
      <li className="pt-1"><Link to={`/issues?assignee=${userId}&status=open${project ? `&project=${project}` : ""}`} className="px-2 text-xs font-medium text-brand-600 hover:underline">Open in Issues →</Link></li>
    </ul>
  );
}
