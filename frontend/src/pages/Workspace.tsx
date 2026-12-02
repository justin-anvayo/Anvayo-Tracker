// The signed-in person's own work: tasks, bugs, leave, time and notifications. Everything here is
// scoped to the current user by the API (assignee=me, scope=mine, recipient=me); nothing lists other people.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, Bell, BellOff, Bug as BugIcon, CalendarClock, CheckCircle2, ChevronDown, ChevronRight, CircleDashed,
  Clock, ExternalLink, FlaskConical, ListTodo, LayoutGrid, MessageSquare, Palmtree, Play, Plus, Send, Timer,
} from "lucide-react";
import { ReactNode, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Pager, useServerPages } from "../components/Pager";
import { api } from "../api";
import { useAuth } from "../auth";
import Attachments from "../components/Attachments";
import { BugLifecycle, BugReproduction } from "../components/BugPanel";
import { allowedMoves } from "../components/issues";
import LogTimeModal from "../components/LogTimeModal";
import { NotificationRow } from "../components/notificationKit";
import { statusOptions } from "../components/options";
import RequestLeaveModal from "../components/RequestLeaveModal";
import Select from "../components/Select";
import {
  Avatar, BugStatusChip, DueDate, EmptyState, Modal, PageHeader, PriorityIcon, SeverityChip, Skeleton, StatusChip, TypeIcon,
} from "../components/ui";
import { isClosed } from "../lib/meta";
import { useProjects } from "../lib/queries";
import { addDaysISO, fmtMinutes, todayISO, weekLabel, weekStartISO } from "../lib/time";
import { useNotifications } from "../notifications";
import type { AppNotification, Issue, IssueDetail, IssueStatus, Page, Project, Timesheet, Week, WorkspaceSummary } from "../types";
import { formatDate, timeAgo } from "../util";
import { MyLeave } from "./Leave";
import { SHEET_STATUS, Tabs, WeekPanel, type TabDef } from "./TimeTracking";

type TabKey = "overview" | "tasks" | "bugs" | "leave" | "time" | "notifications";

export default function Workspace() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = (params.get("tab") ?? "overview") as TabKey;
  const [requesting, setRequesting] = useState(false);
  const { data: s } = useQuery({ queryKey: ["workspace"], queryFn: () => api<WorkspaceSummary>("/api/workspace/"), staleTime: 15_000 });

  const go = (k: string, extra: Record<string, string> = {}) => {
    const next = new URLSearchParams();
    if (k !== "overview") next.set("tab", k);
    Object.entries(extra).forEach(([a, b]) => next.set(a, b));
    setParams(next, { replace: true });
  };

  const tabs: TabDef[] = [
    { key: "overview", label: "Overview", icon: <LayoutGrid size={16} /> },
    { key: "tasks", label: "My tasks", icon: <ListTodo size={16} />, badge: s ? s.tasks.total - s.tasks.completed : undefined },
    { key: "bugs", label: "My bugs", icon: <BugIcon size={16} />, badge: s?.bugs.assigned },
    { key: "leave", label: "My leave", icon: <Palmtree size={16} /> },
    { key: "time", label: "My timesheets", icon: <Clock size={16} />, badge: s?.time.rejected_weeks },
    { key: "notifications", label: "Notifications", icon: <Bell size={16} />, badge: s?.unread },
  ];

  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title={`${hello}, ${user?.full_name.split(" ")[0] ?? ""}`} subtitle="Your tasks, bugs, time and leave in one place."
        actions={<>
          {user?.permissions.log_time && <LogButton />}
          <button className="btn-secondary" onClick={() => setRequesting(true)}><Palmtree size={16} /> Request leave</button>
        </>} />
      <Tabs tabs={tabs} active={tab} onChange={(k) => go(k)} />

      {tab === "overview" && <Overview s={s} go={go} />}
      {tab === "tasks" && <MyTasks filter={params.get("show") ?? "open"} onFilter={(f) => go("tasks", { show: f })} />}
      {tab === "bugs" && <MyBugs filter={params.get("show") ?? "active"} onFilter={(f) => go("bugs", { show: f })} />}
      {tab === "leave" && <MyLeave onRequest={() => setRequesting(true)} />}
      {tab === "time" && <MyTime />}
      {tab === "notifications" && <MyNotifications />}

      <RequestLeaveModal open={requesting} onClose={() => setRequesting(false)} />
    </div>
  );
}

function LogButton({ issue, compact }: { issue?: Pick<Issue, "id" | "key" | "title">; compact?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      {compact
        ? <button className="btn-ghost h-8 px-2 text-xs" title="Log hours" onClick={(e) => { e.stopPropagation(); setOpen(true); }}><Timer size={14} /> Log</button>
        : <button className="btn-primary" onClick={() => setOpen(true)}><Plus size={16} /> Log time</button>}
      <LogTimeModal open={open} onClose={() => setOpen(false)} issue={issue} />
    </>
  );
}

// ---------------------------------------------------------------- overview

function Card({ label, value, hint, icon, tone = "text-slate-500 bg-slate-100", alert, onClick }: {
  label: string; value?: number; hint?: ReactNode; icon: ReactNode; tone?: string; alert?: boolean; onClick: () => void;
}) {
  return (
    <button onClick={onClick} className="card group flex items-start gap-3 p-4 text-left transition hover:-translate-y-0.5 hover:shadow-md">
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${tone}`}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-xs font-medium uppercase tracking-wide text-slate-500">{label}</span>
        <span className={`block text-2xl font-bold tabular-nums ${alert && value ? "text-red-600" : "text-slate-900"}`}>{value ?? "—"}</span>
        {hint && <span className="block truncate text-xs text-slate-500">{hint}</span>}
      </span>
      <ChevronRight size={16} className="mt-1 text-slate-300 transition group-hover:text-slate-500" />
    </button>
  );
}

function Overview({ s, go }: { s?: WorkspaceSummary; go: (k: string, extra?: Record<string, string>) => void }) {
  const { user } = useAuth();
  const today = todayISO();
  const { data: due } = useQuery({
    queryKey: ["workspace", "focus"],
    enabled: !!user,
    queryFn: () => api<Page<Issue>>(`/api/issues/?assignee=${user!.id}&open=1&due_date__lte=${addDaysISO(today, 7)}&ordering=due_date&page_size=8`),
  });
  const { data: recent } = useQuery({ queryKey: ["notifications", "workspace-recent"], queryFn: () => api<Page<AppNotification>>("/api/notifications/?page_size=6") });

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card label="Assigned tasks" value={s?.tasks.total} icon={<ListTodo size={20} />} tone="bg-brand-50 text-brand-600"
          hint={s && `${s.tasks.total - s.tasks.completed} open`} onClick={() => go("tasks", { show: "all" })} />
        <Card label="Pending" value={s?.tasks.pending} icon={<CircleDashed size={20} />}
          hint="Backlog and to do" onClick={() => go("tasks", { show: "pending" })} />
        <Card label="In progress" value={s?.tasks.in_progress} icon={<Play size={20} />} tone="bg-blue-50 text-blue-600"
          hint={s?.tasks.blocked ? `${s.tasks.blocked} blocked` : "Including in review"} onClick={() => go("tasks", { show: "active" })} />
        <Card label="Completed" value={s?.tasks.completed} icon={<CheckCircle2 size={20} />} tone="bg-emerald-50 text-emerald-600"
          hint={s && `${s.tasks.completed_this_week} this week`} onClick={() => go("tasks", { show: "done" })} />
        <Card label="Overdue" value={s?.overdue} icon={<AlertTriangle size={20} />} tone="bg-red-50 text-red-600" alert
          hint="Past due, not finished" onClick={() => go("tasks", { show: "overdue" })} />
        <Card label="Due this week" value={s?.due_this_week} icon={<CalendarClock size={20} />} tone="bg-amber-50 text-amber-600"
          hint={s && `Until ${formatDate(s.week_end)}`} onClick={() => go("tasks", { show: "week" })} />
        <Card label="Assigned bugs" value={s?.bugs.assigned} icon={<BugIcon size={20} />} tone="bg-rose-50 text-rose-600"
          hint={s && [s.bugs.critical && `${s.bugs.critical} critical`, s.bugs.reopened && `${s.bugs.reopened} reopened`, s.bugs.overdue && `${s.bugs.overdue} overdue`].filter(Boolean).join(" · ") || "To fix"}
          onClick={() => go("bugs", { show: "active" })} />
        <Card label="Bugs awaiting QA" value={s?.bugs.awaiting_qa} icon={<FlaskConical size={20} />} tone="bg-violet-50 text-violet-600"
          hint="Fixed, waiting for verification" onClick={() => go("bugs", { show: "qa" })} />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <section className="card overflow-hidden lg:col-span-2">
          <header className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
            <h2 className="font-semibold">Focus: due in the next 7 days</h2>
            <button className="text-xs font-medium text-brand-600 hover:underline" onClick={() => go("tasks", { show: "open" })}>All my tasks →</button>
          </header>
          {!due ? <div className="p-5"><Skeleton className="h-24" /></div>
            : due.results.length ? (
              <ul className="divide-y divide-slate-100">
                {due.results.map((i) => (
                  <li key={i.id}>
                    <Link to={`/issues/${i.id}`} className="flex items-center gap-3 px-5 py-3 text-sm hover:bg-slate-50/60">
                      <TypeIcon type={i.type} />
                      <span className="w-20 shrink-0 text-xs font-semibold text-slate-500">{i.bug?.code ?? i.key}</span>
                      <span className="min-w-0 flex-1 truncate">{i.title}</span>
                      {i.bug ? <BugStatusChip status={i.bug.status} short /> : <StatusChip status={i.status} />}
                      <PriorityIcon priority={i.priority} />
                      <span className="w-28 text-right text-xs"><DueDate due={i.due_date} status={i.status} /></span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <EmptyState icon={<CheckCircle2 size={26} />} title="Nothing due this week" text="No open work of yours is due in the next 7 days." />}
        </section>

        <div className="space-y-6">
          <section className="card p-5">
            <h2 className="mb-3 font-semibold">This week</h2>
            <dl className="space-y-2.5 text-sm">
              <Line label="Logged today" value={s ? fmtMinutes(s.time.today_minutes) || "0h" : "—"} />
              <Line label="Logged this week" value={s ? fmtMinutes(s.time.week_minutes) || "0h" : "—"} />
              <Line label="Timesheet" value={s ? <span className={`chip ${SHEET_STATUS[s.time.week_status].chip}`}>{SHEET_STATUS[s.time.week_status].label}</span> : "—"} />
              {!!s?.time.rejected_weeks && <Line label="Sent back" value={<button className="font-semibold text-red-600 hover:underline" onClick={() => go("time")}>{s.time.rejected_weeks} week{s.time.rejected_weeks > 1 ? "s" : ""} to fix</button>} />}
              <Line label="Paid leave left" value={s ? `${s.leave.left} day${s.leave.left === 1 ? "" : "s"}` : "—"} />
              {!!s?.leave.pending && <Line label="Leave pending" value={<button className="font-semibold text-amber-600 hover:underline" onClick={() => go("leave")}>{s.leave.pending} request{s.leave.pending > 1 ? "s" : ""}</button>} />}
            </dl>
          </section>
          <section className="card overflow-hidden">
            <header className="flex items-center justify-between border-b border-slate-100 px-5 py-3.5">
              <h2 className="font-semibold">Latest updates</h2>
              <button className="text-xs font-medium text-brand-600 hover:underline" onClick={() => go("notifications")}>All →</button>
            </header>
            <ul className="divide-y divide-slate-100">
              {recent?.results.length === 0 && <li className="px-5 py-6 text-center text-sm text-slate-500">You're all caught up.</li>}
              {recent?.results.map((n) => (
                <li key={n.id} className={`px-5 py-2.5 text-sm ${n.is_read ? "" : "bg-brand-50/50"}`}>
                  <Link to={n.link || "/notifications"} className="block hover:text-brand-700">
                    <span className="line-clamp-1 font-medium">{n.title}</span>
                    <span className="text-xs text-slate-500">{timeAgo(n.created_at)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

const Line = ({ label, value }: { label: string; value: ReactNode }) => (
  <div className="flex items-center justify-between gap-3"><dt className="text-slate-500">{label}</dt><dd className="font-medium">{value}</dd></div>
);

function Chips({ items, active, onChange }: { items: { key: string; label: string }[]; active: string; onChange: (k: string) => void }) {
  return (
    <div className="mb-3 flex flex-wrap gap-2">
      {items.map((f) => (
        <button key={f.key} onClick={() => onChange(f.key)}
          className={`rounded-full px-3.5 py-1.5 text-sm font-medium transition ${active === f.key ? "bg-brand-600 text-white shadow-sm" : "bg-surface text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}>
          {f.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- tasks

const TASK_FILTERS = [
  { key: "open", label: "Open", q: "open=1&ordering=due_date" },
  { key: "pending", label: "Pending", q: "status__in=backlog,todo&ordering=due_date" },
  { key: "active", label: "In progress", q: "status__in=in_progress,in_review,blocked&ordering=due_date" },
  { key: "week", label: "Due this week", q: "" },
  { key: "overdue", label: "Overdue", q: "overdue=1&ordering=due_date" },
  { key: "done", label: "Completed", q: "status=done&ordering=-updated_at" },
  { key: "all", label: "All", q: "ordering=-updated_at" },
];

function MyTasks({ filter, onFilter }: { filter: string; onFilter: (f: string) => void }) {
  const { user } = useAuth();
  const today = todayISO();
  const weekEnd = addDaysISO(weekStartISO(today), 6);
  const f = TASK_FILTERS.find((x) => x.key === filter) ?? TASK_FILTERS[0];
  const q = f.key === "week" ? `open=1&due_date__gte=${today}&due_date__lte=${weekEnd}&ordering=due_date` : f.q;
  const taskPages = useServerPages(q);
  const { data, isLoading } = useQuery({
    queryKey: ["issues", "workspace", "tasks", q, taskPages.params], placeholderData: keepPreviousData,
    enabled: !!user,
    queryFn: () => api<Page<Issue>>(`/api/issues/?assignee=${user!.id}&type__in=task,story,epic&${taskPages.params}&${q}`),
  });
  const { data: projects } = useProjects();
  const byId = new Map((projects ?? []).map((p) => [p.id, p]));
  const [submitting, setSubmitting] = useState<Issue | null>(null);
  const [commenting, setCommenting] = useState<Issue | null>(null);

  return (
    <>
      <Chips items={TASK_FILTERS} active={f.key} onChange={onFilter} />
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50/60">
              <tr>
                <th className="th">Task</th><th className="th">Project</th><th className="th">Priority</th><th className="th">Due</th>
                <th className="th">Status</th><th className="th">Assigned by</th><th className="th text-right">Hours</th><th className="th text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading && [0, 1, 2].map((i) => <tr key={i}><td colSpan={8} className="td"><Skeleton className="h-8" /></td></tr>)}
              {data?.results.map((i) => (
                <TaskRow key={i.id} i={i} project={byId.get(i.project)} onSubmit={() => setSubmitting(i)} onComment={() => setCommenting(i)} />
              ))}
              {data?.results.length === 0 && <tr><td colSpan={8}><EmptyState icon={<CheckCircle2 size={26} />} title="No tasks here" text="Nothing assigned to you matches this filter." /></td></tr>}
            </tbody>
          </table>
        </div>
        <Pager {...taskPages.pager(data?.count)} noun="tasks" />
      </div>
      <SubmitWork issue={submitting} project={submitting ? byId.get(submitting.project) : undefined} onClose={() => setSubmitting(null)} />
      <QuickComment issue={commenting} onClose={() => setCommenting(null)} />
    </>
  );
}

function useInvalidateMine() {
  const qc = useQueryClient();
  return () => {
    qc.invalidateQueries({ queryKey: ["issues"] });
    qc.invalidateQueries({ queryKey: ["workspace"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
  };
}

/** Where "Submit work" moves a task: In review when the project's workflow allows it, else Completed. */
function submitTarget(i: Issue, project?: Project): IssueStatus | null {
  const moves = allowedMoves(i, project) ?? [];
  if (i.status !== "in_review" && moves.includes("in_review")) return "in_review";
  if (moves.includes("done")) return "done";
  return null;
}

function TaskRow({ i, project, onSubmit, onComment }: { i: Issue; project?: Project; onSubmit: () => void; onComment: () => void }) {
  const refresh = useInvalidateMine();
  const moves = (allowedMoves(i, project) ?? []).filter((s) => s !== i.status);
  const setStatus = useMutation({
    mutationFn: (status: string) => api(`/api/issues/${i.id}/`, { method: "PATCH", json: { status } }),
    onSuccess: () => { refresh(); toast.success("Status updated."); },
    onError: (e) => toast.error((e as Error).message),
  });
  const target = submitTarget(i, project);
  const est = Number(i.estimate_hours ?? 0);

  return (
    <tr className="hover:bg-slate-50/60">
      <td className="td max-w-md">
        <Link to={`/issues/${i.id}`} className="group flex items-start gap-2">
          <TypeIcon type={i.type} />
          <span className="min-w-0">
            <span className="block text-xs font-semibold text-slate-500">{i.key}{i.parent_key && <span className="font-normal"> · sub of {i.parent_key}</span>}</span>
            <span className="block truncate font-medium group-hover:text-brand-700">{i.title}</span>
            {i.description && <span className="block truncate text-xs text-slate-500">{i.description}</span>}
          </span>
        </Link>
      </td>
      <td className="td"><span className="flex items-center gap-1.5 whitespace-nowrap"><span className="h-2 w-2 rounded-full" style={{ background: i.project_color }} />{i.project_name}</span></td>
      <td className="td"><PriorityIcon priority={i.priority} /></td>
      <td className="td whitespace-nowrap text-xs"><DueDate due={i.due_date} status={i.status} /></td>
      <td className="td">
        {i.permissions.edit && moves.length ? (
          <div className="w-36">
            <Select aria-label="Status" variant="ghost" value={i.status} disabled={setStatus.isPending}
              onChange={(v) => v && v !== i.status && setStatus.mutate(v)} options={statusOptions([i.status, ...moves])} />
          </div>
        ) : <StatusChip status={i.status} />}
      </td>
      <td className="td whitespace-nowrap">
        {i.assigned_by_name
          ? <span className="flex items-center gap-1.5" title={i.assigned_at ? new Date(i.assigned_at).toLocaleString() : undefined}><Avatar name={i.assigned_by_name} size={22} /><span className="text-xs">{i.assigned_by_name}</span></span>
          : <span className="text-xs text-slate-400">—</span>}
      </td>
      <td className="td whitespace-nowrap text-right text-xs tabular-nums">
        <span className={est && i.time_spent / 60 > est ? "font-semibold text-red-600" : ""}>{fmtMinutes(i.time_spent) || "0h"}</span>
        {est > 0 && <span className="text-slate-400"> / {est}h</span>}
      </td>
      <td className="td">
        <div className="flex justify-end gap-1">
          <LogButton issue={i} compact />
          <button className="btn-ghost h-8 px-2 text-xs" title="Comment" onClick={onComment}><MessageSquare size={14} /></button>
          {!isClosed(i.status) && target && i.permissions.edit && (
            <button className="btn-secondary h-8 px-2.5 text-xs" onClick={onSubmit} title={target === "in_review" ? "Send for review" : "Mark completed"}>
              <Send size={13} /> {target === "in_review" ? "Submit" : "Complete"}
            </button>
          )}
        </div>
      </td>
    </tr>
  );
}

function SubmitWork({ issue, project, onClose }: { issue: Issue | null; project?: Project; onClose: () => void }) {
  const refresh = useInvalidateMine();
  const [note, setNote] = useState("");
  const target = issue ? submitTarget(issue, project) : null;
  const submit = useMutation({
    mutationFn: async () => {
      if (!issue || !target) return;
      await api(`/api/issues/${issue.id}/comments/`, { method: "POST", json: { body: `Work submitted: ${note.trim()}` } });
      await api(`/api/issues/${issue.id}/`, { method: "PATCH", json: { status: target } });
    },
    onSuccess: () => { refresh(); toast.success(target === "in_review" ? "Sent for review." : "Marked completed."); setNote(""); onClose(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const open = (issue?.checklist_count ?? 0) - (issue?.checklist_done ?? 0);
  const subOpen = (issue?.subtask_count ?? 0) - (issue?.subtask_done ?? 0);

  return (
    <Modal open={!!issue} onClose={onClose} title={target === "in_review" ? "Submit for review" : "Mark as completed"}>
      {issue && (
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit.mutate(); }}>
          <p className="text-sm text-slate-600"><b>{issue.key}</b> · {issue.title}</p>
          {(open > 0 || subOpen > 0 || issue.open_blockers > 0) && (
            <p className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800 ring-1 ring-amber-200">
              <AlertTriangle size={14} className="mr-1 inline" />
              Still open: {[subOpen > 0 && `${subOpen} subtask${subOpen > 1 ? "s" : ""}`, open > 0 && `${open} checklist item${open > 1 ? "s" : ""}`, issue.open_blockers > 0 && `${issue.open_blockers} blocker${issue.open_blockers > 1 ? "s" : ""}`].filter(Boolean).join(", ")}.
            </p>
          )}
          <label className="block">
            <span className="mb-1 block text-sm font-medium">What did you do?</span>
            <textarea className="input min-h-28" required value={note} onChange={(e) => setNote(e.target.value)}
              placeholder="Summary of the change, links to the PR or build, anything the reviewer should check." />
            <span className="mt-1 block text-xs text-slate-500">Posted as a comment; the reporter and collaborators are notified.</span>
          </label>
          {issue.time_spent === 0 && <p className="text-xs text-amber-700">No time logged on this task yet. Use “Log” before submitting if you worked on it.</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={submit.isPending || !note.trim()}><Send size={15} /> {target === "in_review" ? "Submit for review" : "Mark completed"}</button>
          </div>
        </form>
      )}
    </Modal>
  );
}

function QuickComment({ issue, onClose }: { issue: Issue | null; onClose: () => void }) {
  const qc = useQueryClient();
  const [body, setBody] = useState("");
  const post = useMutation({
    mutationFn: () => api(`/api/issues/${issue!.id}/comments/`, { method: "POST", json: { body } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["issues"] }); qc.invalidateQueries({ queryKey: ["issue", String(issue!.id)] }); toast.success("Comment posted."); setBody(""); onClose(); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal open={!!issue} onClose={onClose} title={`Comment on ${issue?.bug?.code ?? issue?.key ?? ""}`}>
      <form className="space-y-3" onSubmit={(e) => { e.preventDefault(); post.mutate(); }}>
        <p className="truncate text-sm text-slate-600">{issue?.title}</p>
        <textarea className="input min-h-28" autoFocus required value={body} onChange={(e) => setBody(e.target.value)} placeholder="Progress, a question, or a blocker…" />
        <div className="flex justify-end gap-2">
          <Link to={`/issues/${issue?.id}`} className="btn-ghost mr-auto text-sm">Open full discussion <ExternalLink size={13} /></Link>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={post.isPending || !body.trim()}>Post</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------- bugs

const BUG_FILTERS = [
  { key: "active", label: "To fix", q: "state=open,assigned,in_progress,reopened" },
  { key: "qa", label: "Waiting for QA", q: "state=fixed,under_qa" },
  { key: "overdue", label: "Overdue", q: "overdue=1" },
  { key: "closed", label: "Closed", q: "state=verified,rejected,duplicate,cannot_reproduce" },
  { key: "all", label: "All", q: "" },
];

function MyBugs({ filter, onFilter }: { filter: string; onFilter: (f: string) => void }) {
  const { user } = useAuth();
  const f = BUG_FILTERS.find((x) => x.key === filter) ?? BUG_FILTERS[0];
  const bugPages = useServerPages(f.q);
  const { data, isLoading } = useQuery({
    queryKey: ["bugs", "workspace", f.q, bugPages.params], placeholderData: keepPreviousData,
    queryFn: () => api<Page<Issue>>(`/api/bugs/?assignee=${user!.id}&${bugPages.params}&${f.q}`),
    enabled: !!user,
  });
  const [open, setOpen] = useState<number | null>(null);

  return (
    <>
      <Chips items={BUG_FILTERS} active={f.key} onChange={(k) => { setOpen(null); onFilter(k); }} />
      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50/60">
              <tr>
                <th className="th w-8" /><th className="th">Bug</th><th className="th">Severity</th><th className="th">Project</th><th className="th">QA reporter</th>
                <th className="th">Evidence</th><th className="th">Assigned</th><th className="th">Due</th><th className="th">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading && [0, 1, 2].map((i) => <tr key={i}><td colSpan={9} className="td"><Skeleton className="h-8" /></td></tr>)}
              {data?.results.map((i) => (
                <BugRow key={i.id} i={i} open={open === i.id} onToggle={() => setOpen(open === i.id ? null : i.id)} />
              ))}
              {data?.results.length === 0 && <tr><td colSpan={9}><EmptyState icon={<BugIcon size={26} />} title="No bugs here" text="No bugs assigned to you match this filter." /></td></tr>}
            </tbody>
          </table>
        </div>
        <Pager {...bugPages.pager(data?.count)} noun="bugs" />
      </div>
      <p className="mt-3 text-xs text-slate-500">Click a bug to see the reproduction steps and evidence, start the fix, and send it to QA without leaving this page.</p>
    </>
  );
}

function BugRow({ i, open, onToggle }: { i: Issue; open: boolean; onToggle: () => void }) {
  const b = i.bug!;
  const qa = b.qa_owner_detail ?? i.reporter_detail;
  return (
    <>
      <tr className={`cursor-pointer hover:bg-slate-50/60 ${open ? "bg-slate-50/60" : ""}`} onClick={onToggle}>
        <td className="td text-slate-400">{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</td>
        <td className="td max-w-sm">
          <span className="block text-xs font-semibold text-slate-500">{b.code}{b.reopen_count > 0 && <span className="ml-1.5 text-orange-600">↺ reopened {b.reopen_count}×</span>}</span>
          <span className="block truncate font-medium">{i.title}</span>
        </td>
        <td className="td"><SeverityChip severity={b.severity} /></td>
        <td className="td"><span className="flex items-center gap-1.5 whitespace-nowrap"><span className="h-2 w-2 rounded-full" style={{ background: i.project_color }} />{i.project_name}</span></td>
        <td className="td whitespace-nowrap">{qa ? <span className="flex items-center gap-1.5"><Avatar user={qa} size={22} /><span className="text-xs">{qa.full_name}</span></span> : <span className="text-xs text-slate-400">—</span>}</td>
        <td className="td text-xs text-slate-500">{i.attachment_count ? `${i.attachment_count} file${i.attachment_count > 1 ? "s" : ""}` : "—"}</td>
        <td className="td whitespace-nowrap text-xs text-slate-500">{i.assigned_at ? timeAgo(i.assigned_at) : "—"}</td>
        <td className="td whitespace-nowrap text-xs"><DueDate due={i.due_date} status={i.status} /></td>
        <td className="td"><BugStatusChip status={b.status} short /></td>
      </tr>
      {open && <tr><td colSpan={9} className="bg-slate-50/60 p-4"><BugWork id={i.id} /></td></tr>}
    </>
  );
}

/** The developer's working view of one bug: lifecycle actions, reproduction, evidence and a comment box. */
function BugWork({ id }: { id: number }) {
  const qc = useQueryClient();
  const refresh = useInvalidateMine();
  const key = ["issue", String(id)];
  const { data: issue } = useQuery({ queryKey: key, queryFn: () => api<IssueDetail>(`/api/issues/${id}/`) });
  const saved = (d: IssueDetail) => { qc.setQueryData(key, d); qc.invalidateQueries({ queryKey: ["bugs"] }); refresh(); };
  const reload = () => { qc.invalidateQueries({ queryKey: key }); qc.invalidateQueries({ queryKey: ["bugs"] }); };
  const updateBug = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api<IssueDetail>(`/api/bugs/${id}/`, { method: "PATCH", json: patch }),
    onSuccess: saved,
    onError: (e) => toast.error((e as Error).message),
  });
  const [note, setNote] = useState("");
  const comment = useMutation({
    mutationFn: () => api(`/api/issues/${id}/comments/`, { method: "POST", json: { body: note } }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: [...key, "comments"] }); toast.success("Investigation note added."); setNote(""); },
    onError: (e) => toast.error((e as Error).message),
  });

  if (!issue) return <Skeleton className="h-40" />;
  return (
    <div className="grid gap-4 lg:grid-cols-5">
      <div className="space-y-4 lg:col-span-3">
        <BugLifecycle issue={issue} onSaved={saved} />
        <BugReproduction issue={issue} canEdit={issue.permissions.edit} onSave={(patch) => updateBug.mutate(patch)} />
      </div>
      <div className="space-y-4 lg:col-span-2">
        <div className="card p-4">
          <h3 className="mb-2 text-sm font-semibold">Evidence</h3>
          <Attachments issueId={issue.id} attachments={issue.attachments} canUpload={issue.permissions.comment} onChanged={reload} />
        </div>
        <form className="card space-y-2 p-4" onSubmit={(e) => { e.preventDefault(); comment.mutate(); }}>
          <h3 className="text-sm font-semibold">Investigation notes</h3>
          <textarea className="input min-h-24" value={note} onChange={(e) => setNote(e.target.value)} placeholder="Root cause, what you tried, questions for QA…" />
          <div className="flex items-center justify-between gap-2">
            <Link to={`/issues/${id}`} className="text-xs font-medium text-brand-600 hover:underline">Open full bug page →</Link>
            <div className="flex gap-2">
              <LogButton issue={issue} compact />
              <button className="btn-primary h-8 px-3 text-xs" disabled={!note.trim() || comment.isPending}>Add note</button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- time

function MyTime() {
  const [week, setWeek] = useState(weekStartISO(todayISO()));
  const { data: sheets } = useQuery({ queryKey: ["time", "sheets", "mine"], queryFn: () => api<Page<Timesheet>>("/api/time/timesheets/?scope=mine&page_size=26") });
  // Same key WeekPanel uses, so this shares its request.
  const { data: wk } = useQuery({ queryKey: ["time", "week", week, "me"], queryFn: () => api<Week>(`/api/time/week/?start=${week}`) });

  const byTask = new Map<string, { label: string; link?: string; color: string | null; minutes: number; billable: number }>();
  for (const e of wk?.entries ?? []) {
    const k = e.issue ? `i${e.issue}` : `p${e.project ?? 0}`;
    const row = byTask.get(k) ?? {
      label: e.issue ? `${e.issue_key} · ${e.issue_title}` : `${e.project_name ?? "No project"} (general)`,
      link: e.issue ? `/issues/${e.issue}` : undefined, color: e.project_color, minutes: 0, billable: 0,
    };
    row.minutes += e.minutes;
    if (e.billable) row.billable += e.minutes;
    byTask.set(k, row);
  }
  const rows = [...byTask.values()].sort((a, b) => b.minutes - a.minutes);
  const decided = (sheets?.results ?? []).filter((s) => s.status !== "draft");

  return (
    <div className="space-y-6">
      <WeekPanel week={week} onWeek={setWeek} />
      <div className="grid gap-6 lg:grid-cols-2">
        <section className="card overflow-hidden">
          <header className="border-b border-slate-100 px-5 py-4">
            <h2 className="font-semibold">Hours by task</h2>
            <p className="text-xs text-slate-500">{weekLabel(week)} · {fmtMinutes(wk?.billable ?? 0) || "0h"} billable of {fmtMinutes(wk?.total ?? 0) || "0h"}</p>
          </header>
          {rows.length ? (
            <table className="w-full text-sm">
              <thead className="border-b border-slate-100"><tr><th className="th pl-5">Task</th><th className="th text-right">Billable</th><th className="th text-right">Non-billable</th><th className="th pr-5 text-right">Total</th></tr></thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r) => (
                  <tr key={r.label}>
                    <td className="td max-w-xs pl-5">
                      <span className="flex items-center gap-2"><span className="h-2 w-2 shrink-0 rounded-full" style={{ background: r.color ?? "#94a3b8" }} />
                        {r.link ? <Link to={r.link} className="truncate hover:text-brand-700">{r.label}</Link> : <span className="truncate">{r.label}</span>}</span>
                    </td>
                    <td className="td text-right tabular-nums">{fmtMinutes(r.billable) || "—"}</td>
                    <td className="td text-right tabular-nums text-slate-500">{fmtMinutes(r.minutes - r.billable) || "—"}</td>
                    <td className="td pr-5 text-right font-semibold tabular-nums">{fmtMinutes(r.minutes)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="px-5 py-8 text-center text-sm text-slate-500">No time logged this week.</p>}
        </section>

        <section className="card overflow-hidden">
          <header className="border-b border-slate-100 px-5 py-4">
            <h2 className="font-semibold">Submitted weeks</h2>
            <p className="text-xs text-slate-500">Approved, waiting and sent-back timesheets. Click one to open it above.</p>
          </header>
          <ul className="divide-y divide-slate-100">
            {!sheets && <li className="p-5"><Skeleton className="h-16" /></li>}
            {sheets && !decided.length && <li className="px-5 py-8 text-center text-sm text-slate-500">You haven't submitted a timesheet yet.</li>}
            {decided.map((t) => (
              <li key={t.id}>
                <button className={`flex w-full items-start gap-3 px-5 py-3 text-left text-sm hover:bg-slate-50/60 ${t.week_start === week ? "bg-brand-50/40" : ""}`} onClick={() => setWeek(t.week_start)}>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium">{weekLabel(t.week_start)}</span>
                    <span className="block text-xs text-slate-500">
                      {fmtMinutes(t.total_minutes) || "0h"}
                      {t.reviewer_detail && t.reviewed_at && ` · ${SHEET_STATUS[t.status].label.toLowerCase()} by ${t.reviewer_detail.full_name} ${timeAgo(t.reviewed_at)}`}
                    </span>
                    {t.note && <span className={`mt-0.5 block text-xs ${t.status === "rejected" ? "text-red-600" : "text-slate-500"}`}>“{t.note}”</span>}
                  </span>
                  <span className={`chip shrink-0 ${SHEET_STATUS[t.status].chip}`}>{SHEET_STATUS[t.status].label}</span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- notifications

const NOTIF_FILTERS = [
  { key: "all", label: "All", q: "" },
  { key: "unread", label: "Unread", q: "is_read=false" },
  { key: "tasks", label: "Tasks", q: "category=task" },
  { key: "bugs", label: "Bugs", q: "category=bug" },
  { key: "leave", label: "Leave", q: "category=leave" },
  { key: "time", label: "Timesheets", q: "category=timesheet" },
  { key: "company", label: "Company", q: "category=system,hr" },
];

function MyNotifications() {
  const navigate = useNavigate();
  const { unread, markRead, markAllRead } = useNotifications();
  const [filter, setFilter] = useState("all");
  const q = NOTIF_FILTERS.find((f) => f.key === filter)!.q;
  const notePages = useServerPages(q);
  const { data, refetch } = useQuery({
    queryKey: ["notifications", "workspace", q, unread, notePages.params], placeholderData: keepPreviousData,
    queryFn: () => api<Page<AppNotification>>(`/api/notifications/?${notePages.params}&${q}`),
  });
  return (
    <div className="mx-auto max-w-3xl">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <Chips items={NOTIF_FILTERS} active={filter} onChange={setFilter} />
        <button className="btn-secondary h-9" disabled={!unread} onClick={() => markAllRead().then(() => refetch())}>Mark all read</button>
      </div>
      <ul className="card divide-y divide-slate-100 overflow-hidden">
        {data?.results.length === 0 && <li><EmptyState icon={<BellOff size={26} />} title="Nothing here" text="Notifications of this kind will show up here." /></li>}
        {data?.results.map((n) => (
          <li key={n.id}>
            <NotificationRow n={n} onOpen={async () => { await markRead(n.id); refetch(); if (n.link && n.link !== "/notifications") navigate(n.link); }} />
          </li>
        ))}
        {!!data?.count && <li><Pager {...notePages.pager(data.count)} noun="notifications" /></li>}
      </ul>
    </div>
  );
}
