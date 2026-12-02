import { useMutation, useQueryClient } from "@tanstack/react-query";
import { CalendarClock, FolderKanban, Plus, Search } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import DatePicker from "../components/DatePicker";
import { anyOption, peopleOptions, priorityOptions } from "../components/options";
import { Pager, useClientPages } from "../components/Pager";
import Select from "../components/Select";
import { Avatar, EmptyState, Field, Modal, PageHeader, PriorityIcon, Skeleton } from "../components/ui";
import { PROJECT_COLORS, PROJECT_STATE_META } from "../lib/meta";
import { usePeople, useProjects } from "../lib/queries";
import type { Project, ProjectState } from "../types";
import { formatDate } from "../util";

export default function Projects() {
  const { user } = useAuth();
  const { data, isLoading } = useProjects();
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState("");
  const [state, setState] = useState("open");
  const [params, setParams] = useSearchParams();

  // Sidebar "New project" links here with ?new=1
  useEffect(() => {
    if (params.get("new") && user?.permissions.manage_projects) {
      setCreating(true);
      setParams({}, { replace: true });
    }
  }, [params, setParams, user]);
  const list = data
    ?.filter((p) => `${p.key} ${p.name}`.toLowerCase().includes(q.toLowerCase()))
    .filter((p) => !state || (state === "open" ? !["completed", "cancelled"].includes(p.status) : p.status === state));
  const paged = useClientPages(list, [q, state]);

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title={user?.permissions.all_projects ? "All projects" : "My projects"}
        subtitle={user?.permissions.all_projects ? "Every active project and how far along it is." : "Projects you are a member of."}
        actions={
          <>
            <div className="relative">
              <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input className="input w-56 pl-9" placeholder="Filter projects" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="w-44"><Select aria-label="Project status" value={state} onChange={setState} options={[
              { value: "open", label: "In flight" }, anyOption("Any status"),
              ...(Object.keys(PROJECT_STATE_META) as ProjectState[]).map((k) => ({ value: k, label: PROJECT_STATE_META[k].label })),
            ]} /></div>
            {user?.permissions.manage_projects && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> New project</button>}
          </>
        } />

      {isLoading && <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-52 rounded-2xl" />)}</div>}

      {list?.length === 0 && (
        <div className="card">
          <EmptyState icon={<FolderKanban size={26} />} title={q ? "No matching projects" : "No projects yet"}
            text={user?.permissions.manage_projects ? "Create the first project to start tracking work on a board."
              : user?.permissions.all_projects ? "A manager or project admin can create one." : "You aren't a member of any project yet. Ask your manager to add you."}
            action={user?.permissions.manage_projects && !q && <button className="btn-primary" onClick={() => setCreating(true)}><Plus size={16} /> New project</button>} />
        </div>
      )}

      <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
        {paged.rows?.map((p) => <ProjectCard key={p.id} project={p} />)}
      </div>
      <Pager {...paged.pager} noun="projects" bare />

      <ProjectFormModal open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

function ProjectCard({ project: p }: { project: Project }) {
  const state = PROJECT_STATE_META[p.status];
  return (
    <Link to={`/projects/${p.id}`} className="card group relative block overflow-hidden p-5 transition hover:-translate-y-1 hover:shadow-xl">
      <div className="absolute inset-x-0 top-0 h-1" style={{ background: p.color }} />
      <div className="flex items-start gap-3">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white shadow-md" style={{ background: p.color }}>
          {p.key.slice(0, 3)}
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="truncate font-semibold text-slate-900 group-hover:text-brand-700">{p.name}</h3>
          <p className="text-xs font-medium text-slate-500">{p.key} · {p.member_count} member{p.member_count === 1 ? "" : "s"}</p>
        </div>
        <span className="flex shrink-0 items-center gap-1.5"><PriorityIcon priority={p.priority} /><span className={`chip ${state.chip}`}>{state.label}</span></span>
      </div>
      <p className="mt-3 line-clamp-2 min-h-10 text-sm text-slate-600">{p.description || "No description."}</p>

      <div className="mt-4 grid grid-cols-4 gap-2 text-center">
        {([["Tasks", p.task_count, ""], ["Open", p.open_count, ""], ["Bugs", p.open_bug_count, p.open_bug_count ? "text-rose-600" : ""], ["Overdue", p.overdue_count, p.overdue_count ? "text-red-600" : ""]] as const).map(([label, n, tone]) => (
          <div key={label} className="rounded-lg bg-slate-50 py-2">
            <div className={`text-lg font-bold leading-tight ${tone}`}>{n}</div>
            <div className="text-[11px] font-medium uppercase tracking-wide text-slate-500">{label}</div>
          </div>
        ))}
      </div>

      <div className="mt-4">
        <div className="mb-1 flex justify-between text-xs"><span className="text-slate-500">Progress</span><span className="font-semibold">{p.progress}%</span></div>
        <div className="h-2 rounded-full bg-slate-100"><div className="h-full rounded-full" style={{ width: `${p.progress}%`, background: p.color }} /></div>
      </div>

      <div className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
        <Avatar user={p.lead_detail} size={22} />
        <span className="min-w-0 flex-1 truncate">Lead: <span className="font-medium text-slate-700">{p.lead_detail?.full_name ?? "—"}</span></span>
        {p.target_date && (
          <span className={`flex shrink-0 items-center gap-1 ${p.is_overdue ? "font-semibold text-red-600" : ""}`}><CalendarClock size={13} />{formatDate(p.target_date)}</span>
        )}
      </div>
    </Link>
  );
}

export function ProjectFormModal({ open, onClose, project }: { open: boolean; onClose: () => void; project?: Project }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data: people } = usePeople();
  const [form, setForm] = useState({
    name: project?.name ?? "", key: project?.key ?? "", description: project?.description ?? "",
    color: project?.color ?? PROJECT_COLORS[0], lead: String(project?.lead ?? ""),
    status: project?.status ?? "active", priority: String(project?.priority ?? 3),
    start_date: project?.start_date ?? "", target_date: project?.target_date ?? "",
  });
  const [members, setMembers] = useState<number[]>(project?.members ?? []);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const save = useMutation({
    mutationFn: () =>
      api<Project>(project ? `/api/projects/${project.id}/` : "/api/projects/", {
        method: project ? "PATCH" : "POST",
        json: {
          ...form, lead: form.lead ? Number(form.lead) : null, members, priority: Number(form.priority),
          start_date: form.start_date || null, target_date: form.target_date || null,
        },
      }),
    onSuccess: (p) => {
      qc.invalidateQueries({ queryKey: ["projects"] });
      qc.invalidateQueries({ queryKey: ["project", String(p.id)] });
      toast.success(project ? "Project updated." : `Project ${p.key} created.`);
      onClose();
      if (!project) navigate(`/projects/${p.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(Object.fromEntries(Object.keys(err.data).map((k) => [k, err.field(k) ?? ""])));
      toast.error((err as Error).message);
    },
  });

  const onName = (name: string) =>
    setForm((f) => ({
      ...f, name,
      key: project || f.key && f.key !== suggestKey(f.name) ? f.key : suggestKey(name),
    }));

  return (
    <Modal open={open} onClose={onClose} title={project ? "Edit project" : "New project"}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setErrors({}); save.mutate(); }}>
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="sm:col-span-2">
            <Field label="Name" htmlFor="p-name" error={errors.name}>
              <input id="p-name" className="input" value={form.name} onChange={(e) => onName(e.target.value)} required autoFocus placeholder="Customer Portal" />
            </Field>
          </div>
          <Field label="Key" htmlFor="p-key" error={errors.key}>
            <input id="p-key" className="input uppercase" value={form.key} maxLength={10} required placeholder="WEB"
              onChange={(e) => setForm((f) => ({ ...f, key: e.target.value.toUpperCase() }))} />
          </Field>
        </div>
        <Field label="Description" htmlFor="p-desc">
          <textarea id="p-desc" className="input" rows={3} value={form.description} onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-4">
          <Field label="Status" htmlFor="p-status">
            <Select id="p-status" value={form.status} onChange={(v) => setForm((f) => ({ ...f, status: v as ProjectState }))}
              options={(Object.keys(PROJECT_STATE_META) as ProjectState[]).map((k) => ({ value: k, label: PROJECT_STATE_META[k].label }))} />
          </Field>
          <Field label="Priority" htmlFor="p-priority">
            <Select id="p-priority" value={form.priority} onChange={(v) => setForm((f) => ({ ...f, priority: v }))} options={priorityOptions()} />
          </Field>
          <Field label="Start date" htmlFor="p-start" error={errors.start_date}>
            <DatePicker id="p-start" value={form.start_date} onChange={(v) => setForm((f) => ({ ...f, start_date: v }))} placeholder="Not set" />
          </Field>
          <Field label="Expected completion" htmlFor="p-target" error={errors.target_date}>
            <DatePicker id="p-target" value={form.target_date} onChange={(v) => setForm((f) => ({ ...f, target_date: v }))} placeholder="Not set" />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Project lead" htmlFor="p-lead">
            <Select id="p-lead" value={form.lead} onChange={(v) => setForm((f) => ({ ...f, lead: v }))} searchable
              options={[{ value: "", label: "No lead", icon: <Avatar size={22} /> }, ...peopleOptions(people)]} />
          </Field>
          <div>
            <span className="label">Color</span>
            <div className="flex flex-wrap gap-2 pt-1">
              {PROJECT_COLORS.map((c) => (
                <button type="button" key={c} onClick={() => setForm((f) => ({ ...f, color: c }))} aria-label={`Color ${c}`}
                  className={`h-7 w-7 rounded-full transition ${form.color === c ? "ring-2 ring-offset-2" : "hover:scale-110"}`}
                  style={{ background: c, ["--tw-ring-color" as string]: c }} />
              ))}
            </div>
          </div>
        </div>
        <div>
          <span className="label">Members</span>
          <div className="flex max-h-40 flex-wrap gap-2 overflow-y-auto rounded-lg border border-slate-200 p-2">
            {people?.map((p) => {
              const on = members.includes(p.id);
              return (
                <button type="button" key={p.id} onClick={() => setMembers((m) => (on ? m.filter((x) => x !== p.id) : [...m, p.id]))}
                  className={`chip cursor-pointer gap-1.5 py-1 pl-1 ${on ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}>
                  <Avatar user={p} size={18} /> {p.full_name}
                </button>
              );
            })}
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending}>{save.isPending ? "Saving…" : project ? "Save" : "Create project"}</button>
        </div>
      </form>
    </Modal>
  );
}

function suggestKey(name: string) {
  const words = name.toUpperCase().replace(/[^A-Z0-9 ]/g, "").split(/\s+/).filter(Boolean);
  if (!words.length) return "";
  const key = words.length > 1 ? words.map((w) => w[0]).join("") : words[0].slice(0, 4);
  return /^[A-Z]/.test(key) ? key.slice(0, 10) : "";
}
