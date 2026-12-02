import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bug as BugIcon, CalendarDays, LayoutGrid, List, Pencil, Plus, Search, Settings, Trash2 } from "lucide-react";
import { FormEvent, useMemo, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../api";
import CreateIssueModal from "../components/CreateIssueModal";
import { IssueBoard, IssueCalendar, IssueTable, monthRange } from "../components/issues";
import { anyOption, moduleOptions, peopleOptions, typeOptions } from "../components/options";
import Select from "../components/Select";
import { Avatar, PriorityIcon, ProgressBar } from "../components/ui";
import { useConfirm } from "../confirm";
import { PROJECT_STATE_META, STATUS_META, STATUS_ORDER } from "../lib/meta";
import { usePeople } from "../lib/queries";
import type { Issue, IssueStatus, Page, Project, ProjectModule, UserMini, Workflow } from "../types";
import { formatDate } from "../util";
import { ProjectFormModal } from "./Projects";

type View = "board" | "list" | "calendar" | "settings";

export default function ProjectBoard() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") as View) || "board";
  const [q, setQ] = useState("");
  const [who, setWho] = useState<number | "none" | null>(null);
  const [module, setModule] = useState("");
  const [type, setType] = useState("");
  const [createIn, setCreateIn] = useState<IssueStatus | null>(null);
  const [editing, setEditing] = useState(false);
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const { data: project } = useQuery({ queryKey: ["project", id], queryFn: () => api<Project>(`/api/projects/${id}/`) });
  const canWork = !!project?.can_work;

  const query = new URLSearchParams({ project: id!, page_size: "500" });
  if (view === "board") query.set("hide_old_closed", "1");
  if (view === "calendar") { const r = monthRange(month); query.set("due_date__gte", r.from); query.set("due_date__lte", r.to); }
  const issuesKey = ["issues", "project", view, query.toString()];
  const { data: issues, isLoading } = useQuery({
    queryKey: issuesKey, enabled: view !== "settings",
    queryFn: () => api<Page<Issue>>(`/api/issues/?${query}`).then((p) => p.results),
  });

  const assignees = useMemo(() => {
    const map = new Map<number, UserMini>();
    issues?.forEach((i) => i.assignee_detail && map.set(i.assignee_detail.id, i.assignee_detail));
    return [...map.values()];
  }, [issues]);
  const projects = useMemo(() => new Map(project ? [[project.id, project]] : []), [project]);

  const visible = issues?.filter((i) =>
    (!q || `${i.key} ${i.bug?.code ?? ""} ${i.title} ${i.labels}`.toLowerCase().includes(q.toLowerCase())) &&
    (who === null || (who === "none" ? !i.assignee : i.assignee === who)) &&
    (!module || String(i.module ?? "") === module) && (!type || i.type === type),
  );
  const setView = (v: View) => setParams(v === "board" ? {} : { view: v }, { replace: true });
  const filtered = q || who !== null || module || type;
  const defaultStatus: IssueStatus = project?.workflow.statuses.includes("todo") ? "todo" : project?.workflow.statuses[0] ?? "todo";

  return (
    <div className="mx-auto max-w-[1600px]">
      <Link to="/projects" className="mb-3 inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800"><ArrowLeft size={16} /> Projects</Link>

      <div className="mb-5 flex flex-wrap items-start justify-between gap-4">
        <div className="flex items-start gap-4">
          <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl text-base font-bold text-white shadow-lg" style={{ background: project?.color ?? "#6366f1" }}>
            {project?.key.slice(0, 3)}
          </span>
          <div>
            <h1 className="flex flex-wrap items-center gap-2 text-2xl font-bold tracking-tight">
              {project?.name ?? "…"}
              {project && <span className={`chip text-xs ${PROJECT_STATE_META[project.status].chip}`}>{project.status_display}</span>}
              {project && <PriorityIcon priority={project.priority} />}
              {project?.can_manage && <button className="btn-ghost h-8 w-8 p-0" onClick={() => setEditing(true)} aria-label="Edit project"><Pencil size={15} /></button>}
            </h1>
            {project && (
              <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500">
                <span className="flex items-center gap-1.5"><Avatar user={project.lead_detail} size={20} />{project.lead_detail?.full_name ?? "No lead"}</span>
                <span className={project.is_overdue ? "font-medium text-red-600" : ""}>
                  {project.start_date ? formatDate(project.start_date) : "No start"} → {project.target_date ? formatDate(project.target_date) : "no target date"}
                  {project.is_overdue && " · past target"}
                </span>
                <span className="flex items-center gap-2"><ProgressBar value={project.progress} color={project.color} className="w-24" />{project.progress}% done</span>
                <span>{project.task_count} tasks · <Link to={`/bugs?tab=list&project=${project.id}&open=1`} className="hover:text-brand-700">{project.open_bug_count} open bugs</Link>
                  {project.overdue_count > 0 && <> · <span className="font-medium text-red-600">{project.overdue_count} overdue</span></>}</span>
              </div>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex rounded-lg bg-slate-100 p-1">
            {([["board", LayoutGrid, "Board"], ["list", List, "List"], ["calendar", CalendarDays, "Calendar"], ...(project?.can_manage ? [["settings", Settings, "Settings"]] : [])] as [View, typeof List, string][]).map(([v, Icon, label]) => (
              <button key={v} onClick={() => setView(v)}
                className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${view === v ? "bg-surface text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
                <Icon size={15} /> {label}
              </button>
            ))}
          </div>
          {canWork && <Link to={`/bugs/new?project=${id}`} className="btn-secondary"><BugIcon size={16} /> Bug</Link>}
          {canWork && <button className="btn-primary" onClick={() => setCreateIn(defaultStatus)}><Plus size={16} /> Task</button>}
        </div>
      </div>

      {view !== "settings" && (
        <div className="mb-5 flex flex-wrap items-center gap-3">
          <div className="relative">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input w-56 pl-9" placeholder="Search this project" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
          {!!project?.modules.length && (
            <div className="w-44"><Select aria-label="Module" value={module} onChange={setModule} options={[anyOption("All modules"), ...moduleOptions(project.modules)]} /></div>
          )}
          <div className="w-36"><Select aria-label="Type" value={type} onChange={setType} options={[anyOption("Any type"), ...typeOptions()]} /></div>
          <div className="flex items-center -space-x-1.5">
            {assignees.map((u) => (
              <button key={u.id} onClick={() => setWho(who === u.id ? null : u.id)} title={u.full_name}
                className={`rounded-full transition hover:z-10 hover:-translate-y-0.5 ${who === u.id ? "z-10 ring-2 ring-brand-500 ring-offset-2" : ""}`}>
                <Avatar user={u} size={32} ring />
              </button>
            ))}
            <button onClick={() => setWho(who === "none" ? null : "none")} title="Unassigned"
              className={`rounded-full transition hover:-translate-y-0.5 ${who === "none" ? "ring-2 ring-brand-500 ring-offset-2" : ""}`}>
              <Avatar size={32} />
            </button>
          </div>
          {filtered && <button className="text-sm font-medium text-slate-500 hover:text-slate-800" onClick={() => { setQ(""); setWho(null); setModule(""); setType(""); }}>Clear</button>}
        </div>
      )}

      {view === "board" && project && (
        <IssueBoard issues={visible} loading={isLoading} statuses={project.workflow.statuses} projects={projects} queryKey={issuesKey}
          canCreate={canWork} onCreate={setCreateIn} />
      )}
      {view === "list" && <div className="card overflow-hidden"><IssueTable issues={visible} loading={isLoading} showProject={false} /></div>}
      {view === "calendar" && <IssueCalendar month={month} onMonth={setMonth} issues={visible} queryKey={issuesKey} />}
      {view === "settings" && project?.can_manage && <ProjectSettings project={project} />}

      <CreateIssueModal open={createIn !== null} onClose={() => setCreateIn(null)} projectId={Number(id)} status={createIn ?? undefined} />
      {project && editing && <ProjectFormModal open onClose={() => setEditing(false)} project={project} />}
    </div>
  );
}

// ---------------------------------------------------------------- settings: modules and workflow

function ProjectSettings({ project }: { project: Project }) {
  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Modules project={project} />
      <WorkflowEditor project={project} />
    </div>
  );
}

function Modules({ project }: { project: Project }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: people } = usePeople();
  const [name, setName] = useState("");
  const { data: modules } = useQuery({ queryKey: ["modules", project.id], queryFn: () => api<ProjectModule[]>(`/api/modules/?project=${project.id}`) });
  const refresh = () => { qc.invalidateQueries({ queryKey: ["modules", project.id] }); qc.invalidateQueries({ queryKey: ["project"] }); qc.invalidateQueries({ queryKey: ["projects"] }); };
  const add = useMutation({
    mutationFn: () => api("/api/modules/", { method: "POST", json: { project: project.id, name } }),
    onSuccess: () => { setName(""); refresh(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const patch = useMutation({
    mutationFn: ({ id, body }: { id: number; body: Record<string, unknown> }) => api(`/api/modules/${id}/`, { method: "PATCH", json: body }),
    onSuccess: refresh,
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/modules/${id}/`, { method: "DELETE" }),
    onSuccess: refresh,
    onError: (e) => toast.error((e as Error).message),
  });
  const members = people?.filter((p) => project.members.includes(p.id));

  return (
    <section className="card p-5">
      <h3 className="font-semibold">Modules</h3>
      <p className="mb-4 text-sm text-slate-500">Parts of the product that tasks and bugs belong to, like Login, Checkout or Admin. Bug reports break down by module.</p>
      <ul className="divide-y divide-slate-100 rounded-xl border border-slate-100">
        {modules?.map((m) => (
          <li key={m.id} className="flex items-center gap-3 px-3 py-2">
            <input defaultValue={m.name} key={m.name} aria-label="Module name" className="min-w-0 flex-1 bg-transparent text-sm font-medium outline-none"
              onBlur={(e) => e.target.value.trim() && e.target.value !== m.name && patch.mutate({ id: m.id, body: { name: e.target.value.trim() } })} />
            <span className="text-xs text-slate-400">{m.open_count} open / {m.issue_count}</span>
            <div className="w-40"><Select variant="ghost" aria-label="Module lead" value={String(m.lead ?? "")} searchable
              onChange={(v) => patch.mutate({ id: m.id, body: { lead: v ? Number(v) : null } })}
              options={[{ value: "", label: "No owner" }, ...peopleOptions(members)]} /></div>
            <button className="btn-ghost h-7 w-7 p-0 hover:text-red-600" aria-label={`Delete ${m.name}`} onClick={async () => {
              if (await confirm({ title: `Delete module ${m.name}?`, message: m.issue_count ? `${m.issue_count} issue${m.issue_count > 1 ? "s" : ""} will stay, just without a module.` : "It has no issues.", tone: "danger", confirmText: "Delete" })) remove.mutate(m.id);
            }}><Trash2 size={14} /></button>
          </li>
        ))}
        {modules?.length === 0 && <li className="px-3 py-6 text-center text-sm text-slate-400">No modules yet.</li>}
      </ul>
      <form className="mt-3 flex gap-2" onSubmit={(e: FormEvent) => { e.preventDefault(); name.trim() && add.mutate(); }}>
        <input className="input h-9" value={name} onChange={(e) => setName(e.target.value)} placeholder="New module, e.g. Payments" aria-label="New module name" />
        <button className="btn-primary h-9" disabled={!name.trim() || add.isPending}><Plus size={15} /> Add</button>
      </form>
    </section>
  );
}

function WorkflowEditor({ project }: { project: Project }) {
  const qc = useQueryClient();
  const [wf, setWf] = useState<Workflow>(project.workflow);
  const [restrict, setRestrict] = useState(Object.keys(project.workflow.transitions).length > 0);
  const dirty = JSON.stringify(wf) !== JSON.stringify(project.workflow) || restrict !== Object.keys(project.workflow.transitions).length > 0;

  const save = useMutation({
    mutationFn: () => api<Project>(`/api/projects/${project.id}/`, { method: "PATCH", json: { workflow: restrict ? wf : { ...wf, transitions: {} } } }),
    onSuccess: (p) => { setWf(p.workflow); qc.invalidateQueries({ queryKey: ["project"] }); qc.invalidateQueries({ queryKey: ["projects"] }); toast.success("Workflow saved."); },
    onError: (e) => toast.error((e as Error).message),
  });

  const toggleStatus = (s: IssueStatus) => setWf((w) => {
    const on = w.statuses.includes(s);
    const statuses = STATUS_ORDER.filter((x) => (x === s ? !on : w.statuses.includes(x)));
    const transitions = Object.fromEntries(Object.entries(w.transitions)
      .filter(([from]) => statuses.includes(from as IssueStatus))
      .map(([from, to]) => [from, (to ?? []).filter((t) => statuses.includes(t))]));
    return { statuses, transitions };
  });
  const allowed = (from: IssueStatus, to: IssueStatus) => (wf.transitions[from] ?? wf.statuses).includes(to);
  const toggleMove = (from: IssueStatus, to: IssueStatus) => setWf((w) => {
    const current = w.transitions[from] ?? w.statuses.filter((s) => s !== from);
    const next = current.includes(to) ? current.filter((t) => t !== to) : [...current, to];
    return { ...w, transitions: { ...w.transitions, [from]: STATUS_ORDER.filter((s) => next.includes(s)) } };
  });

  return (
    <section className="card p-5">
      <h3 className="font-semibold">Task workflow</h3>
      <p className="mb-4 text-sm text-slate-500">Choose the columns this project uses and, if you want, which moves are allowed. Bugs always follow the QA workflow.</p>
      <div className="flex flex-wrap gap-1.5">
        {STATUS_ORDER.map((s) => {
          const on = wf.statuses.includes(s);
          const locked = s === "done";
          return (
            <button key={s} disabled={locked} onClick={() => toggleStatus(s)} title={locked ? "Completed is always on" : undefined}
              className={`chip cursor-pointer gap-1.5 py-1.5 disabled:cursor-default ${on ? STATUS_META[s].chip : "bg-slate-50 text-slate-400 line-through"}`}>
              <span className={`h-1.5 w-1.5 rounded-full ${on ? STATUS_META[s].dot : "bg-slate-300"}`} />{STATUS_META[s].label}
            </button>
          );
        })}
      </div>

      <label className="mt-5 flex items-center gap-2 text-sm font-medium">
        <input type="checkbox" checked={restrict} onChange={(e) => setRestrict(e.target.checked)} className="h-4 w-4 accent-[var(--color-brand-600)]" />
        Restrict which moves are allowed
      </label>
      <p className="ml-6 text-xs text-slate-500">For example: work must go through In Review before Completed. You and project admins can still override.</p>

      {restrict && (
        <div className="mt-3 overflow-x-auto">
          <table className="text-xs">
            <thead>
              <tr>
                <th className="px-2 py-1 text-left font-semibold text-slate-500">From ↓ To →</th>
                {wf.statuses.map((to) => <th key={to} className="px-1.5 py-1 font-semibold text-slate-500">{STATUS_META[to].label}</th>)}
              </tr>
            </thead>
            <tbody>
              {wf.statuses.map((from) => (
                <tr key={from} className="border-t border-slate-100">
                  <td className="whitespace-nowrap px-2 py-1.5 font-medium">{STATUS_META[from].label}</td>
                  {wf.statuses.map((to) => (
                    <td key={to} className="px-1.5 py-1.5 text-center">
                      {from === to ? <span className="text-slate-300">—</span>
                        : <input type="checkbox" checked={allowed(from, to)} onChange={() => toggleMove(from, to)} aria-label={`${STATUS_META[from].label} to ${STATUS_META[to].label}`}
                            className="h-4 w-4 accent-[var(--color-brand-600)]" />}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="mt-5 flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
        {dirty && <button className="btn-secondary" onClick={() => { setWf(project.workflow); setRestrict(Object.keys(project.workflow.transitions).length > 0); }}>Reset</button>}
        <button className="btn-primary" disabled={!dirty || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : "Save workflow"}</button>
      </div>
    </section>
  );
}
