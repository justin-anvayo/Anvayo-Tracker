import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowLeft, Check, Clock, CornerDownRight, History, Link2, ListChecks, Lock, MessageSquare, Paperclip, Plus, Trash2,
  UserMinus, UserPlus, X,
} from "lucide-react";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../api";
import { useAuth } from "../auth";
import Attachments from "../components/Attachments";
import { BugLifecycle, BugReproduction } from "../components/BugPanel";
import CreateIssueModal from "../components/CreateIssueModal";
import DatePicker from "../components/DatePicker";
import LogTimeModal from "../components/LogTimeModal";
import {
  environmentOptions, moduleOptions, peopleOptions, platformOptions, priorityOptions, severityOptions, typeOptions, unassignedOption,
} from "../components/options";
import Select from "../components/Select";
import { Avatar, ProgressBar, Skeleton, StatusChip, TypeIcon } from "../components/ui";
import { useConfirm } from "../confirm";
import { isClosed, STATUS_META } from "../lib/meta";
import { useAssignees, usePeople, useProjects } from "../lib/queries";
import { fmtMinutes } from "../lib/time";
import type { Activity, Comment, Issue, IssueDetail as Detail, IssueMini, IssueStatus, Page, TimeEntry, UserMini } from "../types";
import { formatDate, timeAgo } from "../util";

export default function IssueDetail() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [tab, setTab] = useState<"comments" | "history" | "work">("comments");
  const [logging, setLogging] = useState(false);
  const [addingSub, setAddingSub] = useState(false);
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [editingDesc, setEditingDesc] = useState(false);
  const [comment, setComment] = useState("");

  const key = ["issue", id];
  const { data: issue, isLoading, isError } = useQuery({ queryKey: key, queryFn: () => api<Detail>(`/api/issues/${id}/`) });
  const { data: assignable } = useAssignees(issue?.project);
  const { data: people } = usePeople();
  const { data: projects } = useProjects();
  const project = projects?.find((p) => p.id === issue?.project);
  const { data: comments } = useQuery({ queryKey: ["issue", id, "comments"], queryFn: () => api<Comment[]>(`/api/issues/${id}/comments/`) });
  const { data: history } = useQuery({ queryKey: ["issue", id, "activity"], queryFn: () => api<Activity[]>(`/api/issues/${id}/activity/`), enabled: tab === "history" });

  useEffect(() => {
    if (issue) { setTitle(issue.title); setDesc(issue.description); }
  }, [issue]);

  const refresh = () => {
    ["issues", "dashboard", "projects", "workload", "bugs"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    qc.invalidateQueries({ queryKey: ["issue", id, "activity"] });
    qc.invalidateQueries({ queryKey: ["issue", id, "comments"] });
  };
  const saved = (d: Detail) => { qc.setQueryData(key, d); refresh(); };
  const reload = () => { qc.invalidateQueries({ queryKey: key }); refresh(); };

  const update = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api<Detail>(`/api/issues/${id}/`, { method: "PATCH", json: patch }),
    onSuccess: saved,
    onError: (e) => toast.error((e as Error).message),
  });
  const updateBug = useMutation({
    mutationFn: (patch: Record<string, unknown>) => api<Detail>(`/api/bugs/${id}/`, { method: "PATCH", json: patch }),
    onSuccess: saved,
    onError: (e) => toast.error((e as Error).message),
  });
  const collaborate = useMutation({
    mutationFn: (join: boolean) => api<Detail>(`/api/issues/${id}/collaborate/`, { method: join ? "POST" : "DELETE" }),
    onSuccess: saved,
    onError: (e) => toast.error((e as Error).message),
  });
  const addComment = useMutation({
    mutationFn: () => api<Comment>(`/api/issues/${id}/comments/`, { method: "POST", json: { body: comment } }),
    onSuccess: () => { setComment(""); refresh(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const deleteComment = useMutation({
    mutationFn: (cid: number) => api(`/api/comments/${cid}/`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["issue", id, "comments"] }),
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: () => api(`/api/issues/${id}/`, { method: "DELETE" }),
    onSuccess: () => { refresh(); toast.success(`${issue?.key} deleted.`); navigate(issue ? `/projects/${issue.project}` : "/issues"); },
    onError: (e) => toast.error((e as Error).message),
  });

  if (isError) return <div className="card mx-auto max-w-lg p-10 text-center"><p className="font-semibold">Issue not found.</p><Link to="/issues" className="btn-secondary mt-4">Back to tasks</Link></div>;
  if (isLoading || !issue) return <div className="mx-auto max-w-6xl space-y-4"><Skeleton className="h-8 w-64" /><Skeleton className="h-64" /></div>;

  // The API sends what this user may do with this issue; the same rules are enforced server side.
  const can = issue.permissions;
  const canWork = can.edit;
  const bug = issue.bug;
  const me = assignable?.find((p) => p.id === user?.id);
  const amCollaborator = issue.collaborators.includes(user?.id ?? -1);
  // Without "assign", people can only take an issue themselves or let it go.
  const assigneeChoices = can.assign
    ? assignable ?? []
    : [me, issue.assignee_detail].filter((p, i, all): p is UserMini => !!p && all.findIndex((q) => q?.id === p.id) === i);
  const qaPeople = (people ?? []).filter((p) => assignable?.some((a) => a.id === p.id));

  const statuses = project?.workflow.statuses ?? [];
  const rule = project?.workflow.transitions[issue.status];
  const reachable = (s: IssueStatus) => s === issue.status || can.override_workflow || !rule || rule.includes(s);

  const setStatus = async (s: IssueStatus) => {
    if (s === issue.status) return;
    if (s === "done") {
      const openSubs = issue.subtasks.filter((t) => !isClosed(t.status)).length;
      const blockers = issue.blocked_by_detail.filter((t) => !isClosed(t.status)).length;
      if (openSubs || blockers) {
        const ok = await confirm({
          title: `Complete ${issue.key}?`, confirmText: "Complete anyway",
          message: [openSubs && `${openSubs} subtask${openSubs > 1 ? "s are" : " is"} still open`, blockers && `it still waits on ${blockers} open issue${blockers > 1 ? "s" : ""}`].filter(Boolean).join(" and ") + ".",
        });
        if (!ok) return;
      }
    }
    update.mutate({ status: s });
  };

  const estimate = Number(issue.estimate_hours ?? 0);
  const actualH = issue.time_spent / 60;

  return (
    <div className="mx-auto max-w-6xl">
      <div className="mb-4 flex flex-wrap items-center gap-2 text-sm text-slate-500">
        <button onClick={() => navigate(-1)} className="btn-ghost h-8 px-2" aria-label="Back"><ArrowLeft size={16} /></button>
        <Link to={`/projects/${issue.project}`} className="flex items-center gap-1.5 font-medium hover:text-slate-800">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: issue.project_color }} />{issue.project_name}
        </Link>
        {issue.parent_detail && <><span>/</span><Link to={`/issues/${issue.parent_detail.id}`} className="font-medium hover:text-slate-800">{issue.parent_detail.key}</Link></>}
        <span>/</span>
        <span className="flex items-center gap-1.5 font-semibold text-slate-700"><TypeIcon type={issue.type} />{bug ? <>{bug.code} <span className="font-normal text-slate-400">· {issue.key}</span></> : issue.key}</span>
        <div className="ml-auto flex flex-wrap gap-2">
          {can.collaborate && issue.assignee !== user?.id && me && (
            <button className="btn-secondary h-8 px-3 text-xs" onClick={() => collaborate.mutate(!amCollaborator)}>
              {amCollaborator ? <><UserMinus size={14} /> Leave</> : <><UserPlus size={14} /> Help on this</>}
            </button>
          )}
          <button className="btn-secondary h-8 px-3 text-xs" onClick={() => { navigator.clipboard.writeText(location.href); toast.success("Link copied."); }}><Link2 size={14} /> Copy link</button>
          {can.delete && (
            <button className="btn-secondary h-8 px-3 text-xs text-red-600 hover:bg-red-50" onClick={async () => {
              if (await confirm({
                title: `Delete ${bug?.code ?? issue.key}?`, tone: "danger", confirmText: "Delete",
                message: <>“{issue.title}” and its subtasks, comments, files, history and logged time will be permanently removed.</>,
              })) remove.mutate();
            }}>
              <Trash2 size={14} /> Delete
            </button>
          )}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1fr_320px]">
        <div className="min-w-0 space-y-5">
          {issue.is_overdue && (
            <Banner tone="red" icon={<AlertTriangle size={16} />}>Overdue since {formatDate(issue.due_date!)}.</Banner>
          )}
          {issue.open_blockers > 0 && (
            <Banner tone="amber" icon={<Lock size={16} />}>Waiting on {issue.open_blockers} open issue{issue.open_blockers > 1 ? "s" : ""}: {issue.blocked_by_detail.filter((b) => !isClosed(b.status)).map((b) => b.key).join(", ")}.</Banner>
          )}

          <div className="card p-6">
            <input value={title} disabled={!canWork} onChange={(e) => setTitle(e.target.value)} aria-label="Title"
              onBlur={() => title.trim() && title !== issue.title && update.mutate({ title: title.trim() })}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              className="w-full rounded-lg border border-transparent bg-transparent px-2 py-1 text-2xl font-bold tracking-tight outline-none hover:border-slate-200 focus:border-brand-500 focus:ring-4 focus:ring-brand-100 disabled:hover:border-transparent" />
            {issue.progress != null && (
              <div className="mt-2 flex items-center gap-2 px-2 text-xs text-slate-500">
                <ProgressBar value={issue.progress} className="w-40" /> {issue.progress}% done
                <span className="text-slate-400">· from {issue.subtask_count ? "subtasks" : "checklist"}</span>
              </div>
            )}

            <h3 className="mb-2 mt-5 px-2 text-sm font-semibold text-slate-700">Description</h3>
            {editingDesc ? (
              <div className="px-2">
                <textarea className="input min-h-40" value={desc} onChange={(e) => setDesc(e.target.value)} autoFocus />
                <div className="mt-2 flex gap-2">
                  <button className="btn-primary h-8 px-3" onClick={() => { update.mutate({ description: desc }); setEditingDesc(false); }}>Save</button>
                  <button className="btn-secondary h-8 px-3" onClick={() => { setDesc(issue.description); setEditingDesc(false); }}>Cancel</button>
                </div>
              </div>
            ) : (
              <div onClick={() => canWork && setEditingDesc(true)}
                className={`min-h-16 whitespace-pre-wrap rounded-lg px-2 py-2 text-sm leading-relaxed text-slate-700 ${canWork ? "cursor-text hover:bg-slate-50" : ""}`}>
                {issue.description || <span className="text-slate-400">{canWork ? "Click to add a description…" : "No description."}</span>}
              </div>
            )}
          </div>

          {bug && <BugLifecycle issue={issue} onSaved={saved} />}
          {bug && <BugReproduction issue={issue} canEdit={canWork} onSave={(patch) => updateBug.mutate(patch)} />}

          {!issue.parent && !bug && (
            <Section title="Subtasks" icon={<CornerDownRight size={15} />} count={issue.subtasks.length ? `${issue.subtasks.filter((s) => s.status === "done").length}/${issue.subtasks.length}` : undefined}
              action={project?.can_work && <button className="btn-ghost h-7 px-2 text-xs" onClick={() => setAddingSub(true)}><Plus size={14} /> Add</button>}>
              {issue.subtasks.length ? <MiniList items={issue.subtasks} /> : <p className="text-sm text-slate-400">Break this into smaller pieces anyone can pick up.</p>}
            </Section>
          )}

          <Checklist issue={issue} canEdit={canWork} onChanged={reload} />

          <Dependencies issue={issue} canEdit={canWork} onSave={(patch) => update.mutate(patch)} />

          <Section title={bug ? "Evidence" : "Attachments"} icon={<Paperclip size={15} />} count={issue.attachments.length ? String(issue.attachments.length) : undefined}>
            <Attachments issueId={issue.id} attachments={issue.attachments} canUpload={can.comment} onChanged={reload} />
          </Section>

          <div className="card p-6">
            <div className="mb-5 flex gap-1 border-b border-slate-100">
              {([["comments", MessageSquare, `Discussion (${comments?.length ?? 0})`], ["work", Clock, `Work log${issue.time_spent ? ` (${fmtMinutes(issue.time_spent)})` : ""}`], ["history", History, "History"]] as const).map(([k, Icon, label]) => (
                <button key={k} onClick={() => setTab(k)}
                  className={`-mb-px flex items-center gap-1.5 border-b-2 px-3 pb-2.5 text-sm font-medium transition ${tab === k ? "border-brand-600 text-brand-700" : "border-transparent text-slate-500 hover:text-slate-800"}`}>
                  <Icon size={15} />{label}
                </button>
              ))}
            </div>

            {tab === "work" ? (
              <WorkLog issueId={issue.id} canLog={!!user?.permissions.log_time} onLog={() => setLogging(true)} />
            ) : tab === "comments" ? (
              <div className="space-y-5">
                {can.comment && (
                  <form className="flex gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); comment.trim() && addComment.mutate(); }}>
                    <Avatar name={user?.full_name} size={34} />
                    <div className="flex-1">
                      <textarea className="input min-h-20" placeholder="Add a comment…" value={comment} onChange={(e) => setComment(e.target.value)}
                        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && comment.trim()) addComment.mutate(); }} />
                      <div className="mt-2 flex items-center gap-3">
                        <button className="btn-primary h-8 px-3" disabled={!comment.trim() || addComment.isPending}>Comment</button>
                        <span className="text-xs text-slate-400">⌘/Ctrl + Enter to send</span>
                      </div>
                    </div>
                  </form>
                )}
                {comments?.length === 0 && <p className="py-4 text-center text-sm text-slate-400">No comments yet.</p>}
                {[...(comments ?? [])].reverse().map((c) => (
                  <div key={c.id} className="group flex gap-3">
                    <Avatar user={c.author_detail} size={34} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">
                        <span className="font-semibold">{c.author_detail?.full_name ?? "Former employee"}</span>
                        <span className="ml-2 text-xs text-slate-400">{timeAgo(c.created_at)}</span>
                      </p>
                      <div className="mt-1 whitespace-pre-wrap rounded-xl rounded-tl-sm bg-slate-50 px-3.5 py-2.5 text-sm text-slate-700">{c.body}</div>
                      {(c.author_detail?.id === user?.id || can.moderate) && (
                        <button onClick={async () => {
                          if (await confirm({ title: "Delete this comment?", message: "This can't be undone.", tone: "danger", confirmText: "Delete" })) deleteComment.mutate(c.id);
                        }} className="mt-1 text-xs text-slate-400 opacity-0 hover:text-red-600 group-hover:opacity-100">Delete</button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <ol className="space-y-3.5">
                {history?.map((a) => (
                  <li key={a.id} className="flex gap-3 text-sm">
                    <Avatar user={a.actor_detail} size={28} />
                    <div className="min-w-0">
                      <p className="text-slate-700"><span className="font-semibold text-slate-900">{a.actor_detail?.full_name ?? "Someone"}</span> {describe(a)}</p>
                      <p className="text-xs text-slate-400">{timeAgo(a.created_at)}</p>
                    </div>
                  </li>
                ))}
                {history?.length === 0 && <p className="text-sm text-slate-400">No history.</p>}
              </ol>
            )}
          </div>
        </div>

        {/* Details sidebar */}
        <aside className="space-y-4 lg:sticky lg:top-24 lg:self-start">
          <LogTimeModal open={logging} onClose={() => setLogging(false)} issue={issue as unknown as Issue} />
          {!bug && (
            <div className="card p-4">
              <p className="label">Status</p>
              <div className="grid grid-cols-2 gap-1.5">
                {statuses.map((s) => {
                  const ok = reachable(s);
                  return (
                    <button key={s} disabled={!canWork || !ok} onClick={() => setStatus(s)} title={!ok ? `${project?.key}'s workflow doesn't allow this move` : undefined}
                      className={`flex items-center gap-1.5 rounded-lg px-2.5 py-2 text-xs font-semibold transition disabled:cursor-not-allowed ${issue.status === s ? `${STATUS_META[s].chip} shadow-xs` : ok ? "bg-slate-50 text-slate-500 hover:bg-slate-100" : "bg-slate-50 text-slate-300"}`}>
                      {issue.status === s ? <Check size={13} /> : <span className={`h-1.5 w-1.5 rounded-full ${STATUS_META[s].dot}`} />}
                      {STATUS_META[s].label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="card divide-y divide-slate-100">
            <Row label={bug ? "Developer" : "Assignee"}>
              <Select variant="ghost" aria-label="Assignee" disabled={!canWork} searchable
                value={String(issue.assignee ?? "")} onChange={(v) => update.mutate({ assignee: v ? Number(v) : null })}
                options={[unassignedOption, ...peopleOptions(assigneeChoices)]} />
              {canWork && me && issue.assignee !== user?.id && (can.assign || !issue.assignee) && (
                <button className="mt-1 text-xs font-medium text-brand-600 hover:underline" onClick={() => update.mutate({ assignee: user?.id })}>Assign to me</button>
              )}
            </Row>
            {bug && (
              <Row label="QA engineer">
                <Select variant="ghost" aria-label="QA engineer" disabled={!can.assign} searchable
                  value={String(bug.qa_owner ?? "")} onChange={(v) => updateBug.mutate({ qa_owner: v ? Number(v) : "" })}
                  options={[{ value: "", label: "Anyone in QA", icon: <Avatar size={22} /> }, ...peopleOptions(qaPeople)]} />
              </Row>
            )}
            <Row label="Collaborators">
              <Collaborators issue={issue} choices={can.assign ? (assignable ?? []).filter((p) => p.id !== issue.assignee) : []}
                onChange={(ids) => update.mutate({ collaborators: ids })} />
            </Row>
            {bug && (
              <Row label="Severity">
                <Select variant="ghost" aria-label="Severity" disabled={!canWork} value={bug.severity}
                  onChange={(v) => updateBug.mutate({ severity: v })} options={severityOptions()} />
              </Row>
            )}
            <Row label="Priority">
              <Select variant="ghost" aria-label="Priority" disabled={!canWork}
                value={String(issue.priority)} onChange={(v) => update.mutate({ priority: Number(v) })} options={priorityOptions()} />
            </Row>
            <Row label="Module">
              <Select variant="ghost" aria-label="Module" disabled={!canWork || !project?.modules.length}
                value={String(issue.module ?? "")} onChange={(v) => update.mutate({ module: v ? Number(v) : null })}
                options={[{ value: "", label: project?.modules.length ? "No module" : "No modules in this project" }, ...moduleOptions(project?.modules)]} />
            </Row>
            {!bug && (
              <Row label="Type">
                <Select variant="ghost" aria-label="Type" disabled={!canWork}
                  value={issue.type} onChange={(v) => update.mutate({ type: v })} options={typeOptions(false)} />
              </Row>
            )}
            <div className="grid grid-cols-2 divide-x divide-slate-100">
              <Row label="Start">
                <DatePicker variant="ghost" aria-label="Start date" disabled={!canWork}
                  value={issue.start_date ?? ""} onChange={(v) => update.mutate({ start_date: v || null })} placeholder="—" />
              </Row>
              <Row label="Due">
                <DatePicker variant="ghost" aria-label="Due date" disabled={!canWork} shortcuts warnPast={!isClosed(issue.status)}
                  value={issue.due_date ?? ""} onChange={(v) => update.mutate({ due_date: v || null })} placeholder="—" />
              </Row>
            </div>
            <Row label="Estimated vs actual">
              <div className="flex items-center gap-2">
                <input type="number" min={0} step={0.5} disabled={!canWork} defaultValue={issue.estimate_hours ?? ""} key={issue.estimate_hours ?? "none"}
                  aria-label="Estimate in hours" placeholder="Estimate"
                  onBlur={(e) => { const v = e.target.value || null; if (v !== issue.estimate_hours && Number(v) !== estimate) update.mutate({ estimate_hours: v }); }}
                  className="w-16 rounded-md bg-slate-50 px-2 py-1 text-sm font-medium outline-none focus:ring-2 focus:ring-brand-200" />
                <span className="text-xs text-slate-400">h est.</span>
                <button className={`ml-auto text-sm font-semibold hover:text-brand-700 ${estimate && actualH > estimate ? "text-red-600" : ""}`} onClick={() => setTab("work")}>
                  {issue.time_spent ? fmtMinutes(issue.time_spent) : "0h"} logged
                </button>
              </div>
              {estimate > 0 && <div className="mt-1.5"><ProgressBar value={(actualH / estimate) * 100} className="w-full" color={actualH > estimate ? "#ef4444" : undefined} /></div>}
              {user?.permissions.log_time && <button className="mt-1.5 text-xs font-medium text-brand-600 hover:underline" onClick={() => setLogging(true)}>+ Log time</button>}
            </Row>
            {bug && <BugEnvironmentRows issue={issue} canEdit={canWork} onSave={(p) => updateBug.mutate(p)} />}
            <Row label="Labels">
              <input disabled={!canWork} defaultValue={issue.labels} key={issue.labels} placeholder="Add labels, comma separated" aria-label="Labels"
                onBlur={(e) => e.target.value !== issue.labels && update.mutate({ labels: e.target.value })}
                className="w-full bg-transparent text-sm font-medium outline-none placeholder:font-normal placeholder:text-slate-400" />
            </Row>
            <Row label={bug ? "Reported by" : "Created by"}>
              <div className="flex items-center gap-2 text-sm font-medium"><Avatar user={issue.reporter_detail} size={24} />{issue.reporter_detail?.full_name ?? "—"}</div>
            </Row>
          </div>

          <div className="space-y-1 px-1 text-xs text-slate-500">
            <p>{bug ? `Reported ${formatDate(bug.reported_on)}` : `Created ${timeAgo(issue.created_at)}`}</p>
            <p>Updated {timeAgo(issue.updated_at)}</p>
            {issue.resolved_at && <p className={issue.status === "done" ? "text-emerald-600" : ""}>{issue.status === "done" ? "Completed" : "Closed"} {timeAgo(issue.resolved_at)}</p>}
          </div>
        </aside>
      </div>

      {addingSub && (
        <CreateIssueModal open onClose={() => setAddingSub(false)} parent={{ id: issue.id, key: issue.key, project: issue.project, module: issue.module }}
          onCreated={() => reload()} />
      )}
    </div>
  );
}

function describe(a: Activity): ReactNode {
  switch (a.action) {
    case "created": return <>created this {a.detail.toLowerCase()}</>;
    case "commented": return <>commented: <span className="text-slate-500">“{a.detail}”</span></>;
    case "bug status": return <>moved the bug <b>{a.detail}</b></>;
    case "fix details": return <>described the fix: <span className="text-slate-500">{a.detail}</span></>;
    case "checklist": case "attachment": case "collaborator": case "link": case "subtask":
      return <>{a.detail}</>;
    case "description": return <>updated the description</>;
    case "steps to reproduce": case "expected result": case "actual result": return <>updated the <b>{a.action}</b></>;
    default: return <>changed <b>{a.action}</b> <span className="text-slate-500">→ {a.detail}</span></>;
  }
}

function Banner({ tone, icon, children }: { tone: "red" | "amber"; icon: ReactNode; children: ReactNode }) {
  const cls = tone === "red" ? "bg-red-50 text-red-700 ring-red-200" : "bg-amber-50 text-amber-800 ring-amber-200";
  return <div className={`flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-medium ring-1 ${cls}`}>{icon}{children}</div>;
}

function Section({ title, icon, count, action, children }: { title: string; icon: ReactNode; count?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="card p-5">
      <div className="mb-3 flex items-center gap-2">
        <h3 className="flex items-center gap-1.5 text-sm font-semibold text-slate-700">{icon}{title}</h3>
        {count && <span className="rounded-full bg-slate-100 px-2 text-xs font-semibold text-slate-500">{count}</span>}
        <span className="ml-auto">{action}</span>
      </div>
      {children}
    </section>
  );
}

function MiniList({ items, onRemove }: { items: IssueMini[]; onRemove?: (i: IssueMini) => void }) {
  return (
    <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100">
      {items.map((t) => (
        <li key={t.id} className="group flex items-center gap-2 px-3 py-2 text-sm">
          <TypeIcon type={t.type} size={14} />
          <Link to={`/issues/${t.id}`} className="shrink-0 text-xs font-semibold text-slate-500 hover:text-brand-700">{t.bug_code ?? t.key}</Link>
          <Link to={`/issues/${t.id}`} className={`min-w-0 flex-1 truncate hover:text-brand-700 ${isClosed(t.status) ? "text-slate-400 line-through" : "text-slate-800"}`}>{t.title}</Link>
          <StatusChip status={t.status} />
          <Avatar user={t.assignee_detail} size={22} />
          {onRemove && <button onClick={() => onRemove(t)} className="text-slate-300 opacity-0 hover:text-red-600 group-hover:opacity-100" aria-label={`Remove link to ${t.key}`}><X size={14} /></button>}
        </li>
      ))}
    </ul>
  );
}

function Checklist({ issue, canEdit, onChanged }: { issue: Detail; canEdit: boolean; onChanged: () => void }) {
  const [text, setText] = useState("");
  const add = useMutation({
    mutationFn: () => api(`/api/issues/${issue.id}/checklist/`, { method: "POST", json: { text } }),
    onSuccess: () => { setText(""); onChanged(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const toggle = useMutation({
    mutationFn: ({ id, is_done }: { id: number; is_done: boolean }) => api(`/api/checklist/${id}/`, { method: "PATCH", json: { is_done } }),
    onSuccess: onChanged,
    onError: (e) => toast.error((e as Error).message),
  });
  const del = useMutation({
    mutationFn: (id: number) => api(`/api/checklist/${id}/`, { method: "DELETE" }),
    onSuccess: onChanged,
    onError: (e) => toast.error((e as Error).message),
  });
  if (!issue.checklist.length && !canEdit) return null;
  const done = issue.checklist.filter((c) => c.is_done).length;
  return (
    <Section title="Checklist" icon={<ListChecks size={15} />} count={issue.checklist.length ? `${done}/${issue.checklist.length}` : undefined}>
      <ul className="space-y-1">
        {issue.checklist.map((c) => (
          <li key={c.id} className="group flex items-center gap-2.5 rounded-lg px-1 py-1 hover:bg-slate-50">
            <input type="checkbox" checked={c.is_done} disabled={!canEdit} onChange={() => toggle.mutate({ id: c.id, is_done: !c.is_done })}
              className="h-4 w-4 rounded border-slate-300 accent-[var(--color-brand-600)]" aria-label={c.text} />
            <span className={`flex-1 text-sm ${c.is_done ? "text-slate-400 line-through" : "text-slate-700"}`}>{c.text}</span>
            {c.is_done && c.done_by_name && <span className="text-[11px] text-slate-400">{c.done_by_name}</span>}
            {canEdit && <button onClick={() => del.mutate(c.id)} className="text-slate-300 opacity-0 hover:text-red-600 group-hover:opacity-100" aria-label={`Remove ${c.text}`}><X size={14} /></button>}
          </li>
        ))}
      </ul>
      {canEdit && (
        <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); text.trim() && add.mutate(); }}>
          <input className="input h-9" value={text} onChange={(e) => setText(e.target.value)} placeholder="Add an item and press Enter" aria-label="New checklist item" />
          <button className="btn-secondary h-9" disabled={!text.trim() || add.isPending}>Add</button>
        </form>
      )}
    </Section>
  );
}

function Dependencies({ issue, canEdit, onSave }: { issue: Detail; canEdit: boolean; onSave: (patch: Record<string, unknown>) => void }) {
  const [kind, setKind] = useState<"blocked_by" | "related">("blocked_by");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return;
    setBusy(true);
    try {
      const found = await api<Page<Issue>>(`/api/issues/?key=${encodeURIComponent(key.trim())}&page_size=1`);
      const other = found.results[0];
      if (!other) { toast.error(`No issue ${key.toUpperCase()} that you can see.`); return; }
      const ids = kind === "blocked_by" ? issue.blocked_by : issue.related;
      if (ids.includes(other.id)) { toast.message("Already linked."); return; }
      onSave({ [kind]: [...ids, other.id] });
      setKey("");
    } finally { setBusy(false); }
  };
  const none = !issue.blocked_by_detail.length && !issue.blocks_detail.length && !issue.related_detail.length;
  if (none && !canEdit) return null;
  return (
    <Section title="Dependencies and links" icon={<Lock size={15} />}>
      <div className="space-y-3">
        {issue.blocked_by_detail.length > 0 && (
          <div><p className="mb-1 text-xs font-semibold text-slate-500">Waits on</p>
            <MiniList items={issue.blocked_by_detail} onRemove={canEdit ? (t) => onSave({ blocked_by: issue.blocked_by.filter((x) => x !== t.id) }) : undefined} /></div>
        )}
        {issue.blocks_detail.length > 0 && (
          <div><p className="mb-1 text-xs font-semibold text-slate-500">Blocks</p><MiniList items={issue.blocks_detail} /></div>
        )}
        {issue.related_detail.length > 0 && (
          <div><p className="mb-1 text-xs font-semibold text-slate-500">Related</p>
            <MiniList items={issue.related_detail} onRemove={canEdit ? (t) => onSave({ related: issue.related.filter((x) => x !== t.id) }) : undefined} /></div>
        )}
        {none && <p className="text-sm text-slate-400">Link work this depends on, or related tasks and bugs.</p>}
        {canEdit && (
          <form onSubmit={add} className="flex flex-wrap gap-2">
            <div className="w-36"><Select aria-label="Link type" value={kind} onChange={(v) => setKind(v as typeof kind)}
              options={[{ value: "blocked_by", label: "Waits on" }, { value: "related", label: "Relates to" }]} /></div>
            <input className="input h-9 w-40 flex-1 uppercase" value={key} onChange={(e) => setKey(e.target.value)} placeholder="WEB-12 or BUG-004" aria-label="Issue key" />
            <button className="btn-secondary h-9" disabled={busy || !key.trim()}>Link</button>
          </form>
        )}
      </div>
    </Section>
  );
}

function Collaborators({ issue, choices, onChange }: { issue: Detail; choices: UserMini[]; onChange: (ids: number[]) => void }) {
  const [adding, setAdding] = useState(false);
  const left = choices.filter((p) => !issue.collaborators.includes(p.id));
  return (
    <div className="space-y-1.5">
      {issue.collaborators_detail.map((c) => (
        <div key={c.id} className="group flex items-center gap-2 text-sm">
          <Avatar user={c} size={22} /><span className="flex-1 truncate">{c.full_name}</span>
          {choices.length > 0 && <button onClick={() => onChange(issue.collaborators.filter((x) => x !== c.id))} className="text-slate-300 opacity-0 hover:text-red-600 group-hover:opacity-100" aria-label={`Remove ${c.full_name}`}><X size={14} /></button>}
        </div>
      ))}
      {!issue.collaborators_detail.length && <p className="text-sm text-slate-400">None</p>}
      {left.length > 0 && (adding ? (
        <Select aria-label="Add collaborator" value="" searchable placeholder="Choose someone"
          onChange={(v) => { if (v) onChange([...issue.collaborators, Number(v)]); setAdding(false); }} options={peopleOptions(left)} />
      ) : (
        <button className="text-xs font-medium text-brand-600 hover:underline" onClick={() => setAdding(true)}>+ Add collaborator</button>
      ))}
    </div>
  );
}

function BugEnvironmentRows({ issue, canEdit, onSave }: { issue: Detail; canEdit: boolean; onSave: (p: Record<string, string>) => void }) {
  const bug = issue.bug!;
  const text = (k: "browser" | "browser_version" | "device" | "os", label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <span className="w-16 shrink-0 text-xs text-slate-400">{label}</span>
      <input disabled={!canEdit} defaultValue={bug[k]} key={bug[k]} placeholder="—" aria-label={label}
        onBlur={(e) => e.target.value !== bug[k] && onSave({ [k]: e.target.value })}
        className="w-full bg-transparent font-medium outline-none placeholder:font-normal placeholder:text-slate-300" />
    </label>
  );
  return (
    <Row label="Environment">
      <div className="grid grid-cols-2 gap-1.5">
        <Select variant="ghost" aria-label="Environment" disabled={!canEdit} value={bug.environment} onChange={(v) => onSave({ environment: v })} options={environmentOptions()} />
        <Select variant="ghost" aria-label="Platform" disabled={!canEdit} value={bug.platform} onChange={(v) => onSave({ platform: v })} options={platformOptions()} />
      </div>
      <div className="mt-1.5 space-y-1">
        {bug.platform === "web" ? <>{text("browser", "Browser")}{text("browser_version", "Version")}</> : text("device", "Device")}
        {text("os", "OS")}
      </div>
    </Row>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="px-4 py-3">
      <p className="mb-1 text-xs font-semibold uppercase tracking-wider text-slate-400">{label}</p>
      {children}
    </div>
  );
}

function WorkLog({ issueId, canLog, onLog }: { issueId: number; canLog: boolean; onLog: () => void }) {
  const { data } = useQuery({
    queryKey: ["time", "issue", issueId],
    queryFn: () => api<Page<TimeEntry>>(`/api/time/entries/?issue=${issueId}&page_size=100`),
  });
  const total = data?.results.reduce((s, e) => s + e.minutes, 0) ?? 0;
  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <p className="text-sm text-slate-500">{data ? <><b className="text-slate-900">{fmtMinutes(total)}</b> logged by the people you can see</> : "Loading…"}</p>
        {canLog && <button className="btn-primary h-8 px-3" onClick={onLog}><Plus size={15} /> Log time</button>}
      </div>
      <ul className="divide-y divide-slate-100">
        {data?.results.map((e) => (
          <li key={e.id} className="flex items-center gap-3 py-2.5 text-sm">
            <Avatar user={e.user_detail} size={28} />
            <span className="min-w-0 flex-1">
              <span className="block font-medium">{e.user_detail.full_name}</span>
              <span className="block truncate text-xs text-slate-500">{formatDate(e.date)}{e.description && ` · ${e.description}`}</span>
            </span>
            {!e.billable && <span className="chip bg-slate-100 text-slate-500">Non-billable</span>}
            <span className="font-semibold">{fmtMinutes(e.minutes)}</span>
          </li>
        ))}
        {data?.results.length === 0 && <li className="py-6 text-center text-sm text-slate-400">No time logged on this issue yet.</li>}
      </ul>
    </div>
  );
}

