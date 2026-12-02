// Shared issue views: table, Kanban board and due-date calendar. Used by the Issues page and project pages.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowDown, ArrowUp, Calendar, ChevronLeft, ChevronRight, CornerDownRight, ListChecks, Lock, MessageSquare, Paperclip, Plus } from "lucide-react";
import { DragEvent, ReactNode, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../api";
import { fmtHours, isClosed, STATUS_META } from "../lib/meta";
import { fmtMinutes } from "../lib/time";
import type { Issue, IssueStatus, Project } from "../types";
import { formatDate, timeAgo } from "../util";
import { Avatar, BugStatusChip, DueDate, PriorityIcon, ProgressBar, SeverityChip, Skeleton, StatusChip, TypeIcon } from "./ui";

const invalidate = (qc: ReturnType<typeof useQueryClient>) =>
  ["issues", "dashboard", "projects", "project", "workload", "bugs"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));

/** Where an issue may move next under its project's workflow; null = anywhere enabled. */
export function allowedMoves(issue: Issue, project?: Project): IssueStatus[] | null {
  if (!project || issue.permissions.override_workflow) return project?.workflow.statuses ?? null;
  const rule = project.workflow.transitions[issue.status];
  return rule ?? project.workflow.statuses;
}

function Badges({ i }: { i: Issue }) {
  return (
    <>
      {i.open_blockers > 0 && <span className="chip bg-red-50 py-0 text-[11px] text-red-700" title={`Waiting on ${i.open_blockers} open issue(s)`}><Lock size={10} /> {i.open_blockers}</span>}
      {i.subtask_count > 0 && <span className="inline-flex items-center gap-0.5 text-xs text-slate-400" title="Subtasks done"><CornerDownRight size={12} />{i.subtask_done}/{i.subtask_count}</span>}
      {i.checklist_count > 0 && <span className="inline-flex items-center gap-0.5 text-xs text-slate-400" title="Checklist"><ListChecks size={12} />{i.checklist_done}/{i.checklist_count}</span>}
      {i.attachment_count > 0 && <span className="inline-flex items-center gap-0.5 text-xs text-slate-400"><Paperclip size={12} />{i.attachment_count}</span>}
      {i.comment_count > 0 && <span className="inline-flex items-center gap-0.5 text-xs text-slate-400"><MessageSquare size={12} />{i.comment_count}</span>}
    </>
  );
}

export function IssueStatusCell({ i }: { i: Issue }) {
  return i.bug ? <BugStatusChip status={i.bug.status} short /> : <StatusChip status={i.status} />;
}

// ---------------------------------------------------------------- table

export type SortKey = "number" | "title" | "status" | "priority" | "due_date" | "updated_at";

export function IssueTable({ issues, loading, showProject = true, ordering, onSort, empty }: {
  issues?: Issue[];
  loading?: boolean;
  showProject?: boolean;
  ordering?: string;
  onSort?: (o: string) => void;
  empty?: ReactNode;
}) {
  const navigate = useNavigate();
  const Th = ({ k, children, className = "" }: { k?: SortKey; children: ReactNode; className?: string }) => {
    if (!k || !onSort) return <th className={`th ${className}`}>{children}</th>;
    const active = ordering?.replace("-", "") === k;
    const desc = ordering?.startsWith("-");
    return (
      <th className={`th ${className}`}>
        <button className={`inline-flex items-center gap-1 hover:text-slate-800 ${active ? "text-slate-800" : ""}`}
          onClick={() => onSort(active && !desc ? `-${k}` : k)}>
          {children}{active && (desc ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
        </button>
      </th>
    );
  };
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <thead className="border-b border-slate-100 bg-slate-50/60">
          <tr>
            <th className="th w-8" />
            <Th k="number">Key</Th>
            <Th k="title">Summary</Th>
            <Th k="status">Status</Th>
            <th className="th">Assignee</th>
            <Th k="priority">P</Th>
            <Th k="due_date">Due</Th>
            <th className="th">Progress</th>
            <th className="th whitespace-nowrap" title="Estimated / actual hours">Est / Act</th>
            <Th k="updated_at">Updated</Th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100">
          {loading && [0, 1, 2, 3, 4].map((n) => <tr key={n}><td colSpan={10} className="td"><Skeleton className="h-6" /></td></tr>)}
          {issues?.map((i) => (
            <tr key={i.id} onClick={() => navigate(`/issues/${i.id}`)}
              className={`cursor-pointer transition hover:bg-brand-50/40 ${i.is_overdue ? "bg-red-50/40" : ""} ${isClosed(i.status) ? "opacity-70" : ""}`}>
              <td className="td"><TypeIcon type={i.type} /></td>
              <td className="td whitespace-nowrap text-xs font-semibold text-slate-500">
                {showProject && <span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: i.project_color }} />}
                {i.bug ? <span title={i.key}>{i.bug.code}</span> : i.key}
              </td>
              <td className="td min-w-64 max-w-md">
                <Link to={`/issues/${i.id}`} onClick={(e) => e.stopPropagation()}
                  className={`font-medium text-slate-900 hover:text-brand-700 ${i.status === "cancelled" ? "line-through" : ""}`}>{i.title}</Link>
                <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                  {i.parent_key && <span className="text-[11px] text-slate-400">↳ {i.parent_key}</span>}
                  {i.module_name && <span className="chip bg-slate-100 py-0 text-[11px] text-slate-600">{i.module_name}</span>}
                  {i.bug && <SeverityChip severity={i.bug.severity} />}
                  {i.labels.split(",").map((l) => l.trim()).filter(Boolean).map((l) => <span key={l} className="chip bg-violet-50 py-0 text-[11px] text-violet-700">{l}</span>)}
                  <Badges i={i} />
                </div>
              </td>
              <td className="td"><IssueStatusCell i={i} /></td>
              <td className="td">
                <span className="flex items-center gap-2 whitespace-nowrap">
                  <Avatar user={i.assignee_detail} size={24} />
                  <span className="text-slate-700">{i.assignee_detail?.full_name ?? <span className="text-slate-400">Unassigned</span>}</span>
                  {i.collaborators_detail.length > 0 && <span className="text-xs text-slate-400">+{i.collaborators_detail.length}</span>}
                </span>
              </td>
              <td className="td"><PriorityIcon priority={i.priority} /></td>
              <td className="td whitespace-nowrap text-xs"><DueDate due={i.due_date} status={i.status} /></td>
              <td className="td whitespace-nowrap">
                {i.progress != null ? <span className="flex items-center gap-1.5 text-xs text-slate-500"><ProgressBar value={i.progress} className="w-14" />{i.progress}%</span>
                  : <span className="text-xs text-slate-300">—</span>}
              </td>
              <td className="td whitespace-nowrap text-xs text-slate-500">
                {fmtHours(i.estimate_hours)} / <span className={i.estimate_hours && i.time_spent / 60 > Number(i.estimate_hours) ? "font-semibold text-red-600" : ""}>
                  {i.time_spent ? fmtMinutes(i.time_spent, true) : "—"}</span>
              </td>
              <td className="td whitespace-nowrap text-xs text-slate-500">{timeAgo(i.updated_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {issues?.length === 0 && empty}
    </div>
  );
}

// ---------------------------------------------------------------- board

export function IssueBoard({ issues, loading, statuses, projects, queryKey, onCreate, canCreate }: {
  issues?: Issue[];
  loading?: boolean;
  statuses: IssueStatus[];
  /** For workflow rules; keyed by project id. */
  projects?: Map<number, Project>;
  queryKey: unknown[];
  onCreate?: (status: IssueStatus) => void;
  canCreate?: boolean;
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [dragging, setDragging] = useState<Issue | null>(null);
  const [over, setOver] = useState<IssueStatus | null>(null);

  const move = useMutation({
    mutationFn: ({ issue, status }: { issue: Issue; status: IssueStatus }) =>
      api<Issue>(`/api/issues/${issue.id}/`, { method: "PATCH", json: { status } }),
    onMutate: async ({ issue, status }) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData(queryKey);
      qc.setQueryData<Issue[]>(queryKey, (old) => old?.map((i) => (i.id === issue.id ? { ...i, status } : i)));
      return { prev };
    },
    onError: (err, _v, ctx) => { qc.setQueryData(queryKey, ctx?.prev); toast.error((err as Error).message); },
    onSettled: () => invalidate(qc),
  });

  const allowed = dragging ? allowedMoves(dragging, projects?.get(dragging.project)) : null;
  const canDrop = (s: IssueStatus) => !!dragging && dragging.status !== s && (!allowed || allowed.includes(s));

  const onDrop = (e: DragEvent, status: IssueStatus) => {
    e.preventDefault();
    setOver(null);
    const issue = dragging;
    setDragging(null);
    if (issue && canDrop(status)) move.mutate({ issue, status });
  };

  return (
    <div className="-mx-4 flex gap-3 overflow-x-auto px-4 pb-4 md:mx-0 md:px-0">
      {statuses.map((status) => {
        const col = issues?.filter((i) => i.status === status) ?? [];
        const meta = STATUS_META[status];
        const dim = dragging && !canDrop(status) && dragging.status !== status;
        return (
          <div key={status}
            onDragOver={(e) => { if (canDrop(status)) { e.preventDefault(); setOver(status); } }}
            onDragLeave={() => setOver((s) => (s === status ? null : s))}
            onDrop={(e) => onDrop(e, status)}
            className={`flex w-72 shrink-0 flex-col rounded-2xl bg-slate-100/80 p-2 transition ${over === status ? "bg-brand-50 ring-2 ring-brand-300" : ""} ${dim ? "opacity-40" : ""}`}>
            <div className="flex items-center justify-between px-2 py-2">
              <span className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600">
                <span className={`h-2 w-2 rounded-full ${meta.dot}`} />{meta.label}
                <span className="rounded-full bg-surface px-2 py-0.5 text-slate-500 shadow-xs">{col.length}</span>
              </span>
              {canCreate && onCreate && !isClosed(status) && (
                <button className="btn-ghost h-7 w-7 p-0" onClick={() => onCreate(status)} aria-label={`Add to ${meta.label}`}><Plus size={16} /></button>
              )}
            </div>
            <div className="flex min-h-32 flex-1 flex-col gap-2">
              {loading && [0, 1].map((n) => <Skeleton key={n} className="h-24 rounded-xl" />)}
              {col.map((i) => (
                <BoardCard key={i.id} i={i} draggable={i.permissions.edit && !i.bug}
                  onDragStart={() => setDragging(i)} onDragEnd={() => { setDragging(null); setOver(null); }}
                  onOpen={() => navigate(`/issues/${i.id}`)} />
              ))}
              {!loading && col.length === 0 && (
                <div className="flex flex-1 items-center justify-center rounded-xl border-2 border-dashed border-slate-200 p-4 text-xs text-slate-400">
                  {dragging && canDrop(status) ? "Drop here" : "Empty"}
                </div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function BoardCard({ i, draggable, onDragStart, onDragEnd, onOpen }: {
  i: Issue; draggable: boolean; onDragStart: () => void; onDragEnd: () => void; onOpen: () => void;
}) {
  return (
    <div draggable={draggable} title={i.bug && i.permissions.edit ? "Bugs move through the QA workflow: open it to change status" : undefined}
      onDragStart={(e) => { e.dataTransfer.setData("text/plain", String(i.id)); e.dataTransfer.effectAllowed = "move"; onDragStart(); }}
      onDragEnd={onDragEnd} onClick={onOpen}
      className={`group cursor-pointer rounded-xl border bg-surface p-3 shadow-xs transition hover:-translate-y-0.5 hover:border-brand-200 hover:shadow-md ${i.is_overdue ? "border-red-200" : "border-slate-200/70"}`}>
      <div className="mb-1 flex flex-wrap items-center gap-1.5">
        {i.bug && <BugStatusChip status={i.bug.status} short />}
        {i.bug && <SeverityChip severity={i.bug.severity} />}
        {i.module_name && <span className="chip bg-slate-100 py-0 text-[11px] text-slate-600">{i.module_name}</span>}
        {i.parent_key && <span className="text-[11px] text-slate-400">↳ {i.parent_key}</span>}
      </div>
      <p className={`text-sm font-medium leading-snug text-slate-800 group-hover:text-brand-700 ${isClosed(i.status) ? "text-slate-500 line-through decoration-slate-300" : ""}`}>{i.title}</p>
      {i.progress != null && !isClosed(i.status) && (
        <div className="mt-2 flex items-center gap-2 text-[11px] text-slate-500"><ProgressBar value={i.progress} className="flex-1" />{i.progress}%</div>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {i.due_date && (
          <span className={`inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium ${i.is_overdue ? "bg-red-50 text-red-700" : "bg-slate-100 text-slate-600"}`}>
            <Calendar size={11} /> {formatDate(i.due_date)}
          </span>
        )}
        <Badges i={i} />
      </div>
      <div className="mt-2.5 flex items-center gap-2">
        <TypeIcon type={i.type} />
        <span className="text-xs font-semibold text-slate-500">{i.bug?.code ?? i.key}</span>
        <span className="ml-auto flex items-center gap-1.5">
          {i.estimate_hours && <span className="rounded-full bg-slate-100 px-1.5 text-[11px] font-semibold text-slate-600" title="Estimate">{fmtHours(i.estimate_hours)}</span>}
          <PriorityIcon priority={i.priority} />
          <span className="flex -space-x-1.5">
            <Avatar user={i.assignee_detail} size={24} ring />
            {i.collaborators_detail.slice(0, 2).map((c) => <Avatar key={c.id} user={c} size={24} ring />)}
          </span>
        </span>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- calendar

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

/** First and last day shown for a month grid (Monday-start weeks). */
export function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const first = new Date(y, m - 1, 1);
  const start = new Date(first);
  start.setDate(1 - ((first.getDay() + 6) % 7));
  const last = new Date(y, m, 0);
  const end = new Date(last);
  end.setDate(last.getDate() + (6 - ((last.getDay() + 6) % 7)));
  return { from: iso(start), to: iso(end) };
}

export function IssueCalendar({ month, onMonth, issues, queryKey }: {
  month: string; onMonth: (m: string) => void; issues?: Issue[]; queryKey: unknown[];
}) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [over, setOver] = useState<string | null>(null);
  const { from, to } = monthRange(month);
  const days = useMemo(() => {
    const out: string[] = [];
    const d = new Date(from + "T00:00:00");
    while (iso(d) <= to) { out.push(iso(d)); d.setDate(d.getDate() + 1); }
    return out;
  }, [from, to]);
  const byDay = useMemo(() => {
    const map = new Map<string, Issue[]>();
    issues?.forEach((i) => i.due_date && map.set(i.due_date, [...(map.get(i.due_date) ?? []), i]));
    return map;
  }, [issues]);

  const reschedule = useMutation({
    mutationFn: ({ issue, day }: { issue: Issue; day: string }) => api(`/api/issues/${issue.id}/`, { method: "PATCH", json: { due_date: day } }),
    onMutate: async ({ issue, day }) => {
      await qc.cancelQueries({ queryKey });
      const prev = qc.getQueryData(queryKey);
      qc.setQueryData<Issue[]>(queryKey, (old) => old?.map((i) => (i.id === issue.id ? { ...i, due_date: day } : i)));
      return { prev };
    },
    onError: (err, _v, ctx) => { qc.setQueryData(queryKey, ctx?.prev); toast.error((err as Error).message); },
    onSettled: () => invalidate(qc),
  });

  const [y, m] = month.split("-").map(Number);
  const shift = (n: number) => { const d = new Date(y, m - 1 + n, 1); onMonth(iso(d).slice(0, 7)); };
  const today = iso(new Date());
  const label = new Date(y, m - 1, 1).toLocaleDateString(undefined, { month: "long", year: "numeric" });

  return (
    <div className="card overflow-hidden">
      <div className="flex items-center gap-2 border-b border-slate-100 px-4 py-3">
        <button className="btn-ghost h-8 w-8 p-0" onClick={() => shift(-1)} aria-label="Previous month"><ChevronLeft size={16} /></button>
        <button className="btn-ghost h-8 w-8 p-0" onClick={() => shift(1)} aria-label="Next month"><ChevronRight size={16} /></button>
        <h3 className="font-semibold">{label}</h3>
        <button className="btn-secondary ml-auto h-8 px-3 text-xs" onClick={() => onMonth(today.slice(0, 7))}>Today</button>
      </div>
      <div className="grid grid-cols-7 border-b border-slate-100 bg-slate-50/60 text-center text-[11px] font-semibold uppercase tracking-wider text-slate-500">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => <div key={d} className="py-2">{d}</div>)}
      </div>
      <div className="grid grid-cols-7">
        {days.map((d) => {
          const list = byDay.get(d) ?? [];
          const inMonth = d.slice(0, 7) === month;
          return (
            <div key={d}
              onDragOver={(e) => { e.preventDefault(); setOver(d); }} onDragLeave={() => setOver((o) => (o === d ? null : o))}
              onDrop={(e) => {
                e.preventDefault(); setOver(null);
                const issue = issues?.find((i) => i.id === Number(e.dataTransfer.getData("text/plain")));
                if (issue && issue.due_date !== d) reschedule.mutate({ issue, day: d });
              }}
              className={`min-h-28 border-b border-r border-slate-100 p-1.5 ${inMonth ? "" : "bg-slate-50/50"} ${over === d ? "bg-brand-50" : ""}`}>
              <p className={`mb-1 text-right text-xs ${d === today ? "font-bold text-brand-600" : inMonth ? "text-slate-500" : "text-slate-300"}`}>{Number(d.slice(8))}</p>
              <div className="space-y-1">
                {list.slice(0, 4).map((i) => (
                  <button key={i.id} draggable={i.permissions.edit && !isClosed(i.status)}
                    onDragStart={(e) => e.dataTransfer.setData("text/plain", String(i.id))}
                    onClick={() => navigate(`/issues/${i.id}`)} title={`${i.bug?.code ?? i.key} ${i.title}`}
                    className={`flex w-full items-center gap-1 truncate rounded-md px-1.5 py-0.5 text-left text-[11px] ring-1 ring-inset transition hover:ring-brand-300
                      ${i.is_overdue ? "bg-red-50 text-red-700 ring-red-200" : isClosed(i.status) ? "bg-slate-50 text-slate-400 line-through ring-slate-100" : "bg-surface text-slate-700 ring-slate-200"}`}>
                    <span className="h-1.5 w-1.5 shrink-0 rounded-full" style={{ background: i.project_color }} />
                    <span className="truncate">{i.title}</span>
                  </button>
                ))}
                {list.length > 4 && <p className="px-1 text-[11px] text-slate-400">+{list.length - 4} more</p>}
              </div>
            </div>
          );
        })}
      </div>
      <p className="px-4 py-2 text-center text-xs text-slate-400">Drag an issue to another day to change its due date · red = overdue</p>
    </div>
  );
}
