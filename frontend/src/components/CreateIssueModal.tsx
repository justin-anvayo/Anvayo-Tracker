import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Bug as BugIcon } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { STATUS_META } from "../lib/meta";
import { useAssignees, useProjects } from "../lib/queries";
import type { IssueDetail, IssueStatus, IssueType } from "../types";
import { Checkbox } from "./controls";
import DatePicker from "./DatePicker";
import { moduleOptions, peopleOptions, priorityOptions, projectOptions, typeOptions, unassignedOption } from "./options";
import Select from "./Select";
import { Field, Modal } from "./ui";

interface Props {
  open: boolean;
  onClose: () => void;
  projectId?: number;
  status?: IssueStatus;
  /** Pre-fills the due date (e.g. when creating from the calendar). */
  dueDate?: string;
  /** Creates a subtask of this issue (same project). */
  parent?: { id: number; key: string; project: number; module: number | null };
  onCreated?: (issue: IssueDetail) => void;
}

const blank = {
  title: "", description: "", type: "task" as IssueType, priority: "3", assignee: "", module: "",
  start_date: "", due_date: "", estimate_hours: "", story_points: "", labels: "",
};

export default function CreateIssueModal({ open, onClose, projectId, status, dueDate, parent, onCreated }: Props) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { data: allProjects } = useProjects();
  // Only projects this user can add issues to (the API rejects the rest).
  const projects = allProjects?.filter((p) => p.can_work);
  const [project, setProject] = useState("");
  const current = projects?.find((p) => String(p.id) === project);
  const { data: assignable } = useAssignees(project || undefined);
  // Project admins, managers and QA assign to anyone on the project; others only to themselves.
  const people = user?.permissions.manage_issues ? assignable : assignable?.filter((p) => p.id === user?.id);
  const [form, setForm] = useState(blank);
  const [collaborators, setCollaborators] = useState<number[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [another, setAnother] = useState(false);

  useEffect(() => {
    if (open) {
      const want = parent?.project ?? projectId;
      const preferred = projects?.find((p) => p.id === want) ?? projects?.[0];
      setProject(String(preferred?.id ?? ""));
      setErrors({});
      setForm((f) => ({ ...f, due_date: dueDate ?? f.due_date, module: parent?.module ? String(parent.module) : f.module }));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, projectId, allProjects, dueDate, parent]);

  // Moving to another project clears people and a module that aren't on it.
  useEffect(() => {
    if (form.assignee && people && !people.some((p) => String(p.id) === form.assignee)) setForm((f) => ({ ...f, assignee: "" }));
    if (people) setCollaborators((c) => c.filter((id) => people.some((p) => p.id === id)));
  }, [people, form.assignee]);
  useEffect(() => {
    if (form.module && current && !current.modules.some((m) => String(m.id) === form.module)) setForm((f) => ({ ...f, module: "" }));
  }, [current, form.module]);

  const statuses = current?.workflow.statuses ?? [];
  const startStatus: IssueStatus | undefined = status && statuses.includes(status) ? status
    : statuses.includes("todo") ? "todo" : statuses[0];

  const set = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setForm((f) => ({ ...f, [k]: e.target.value }));
  const pick = (k: keyof typeof blank) => (v: string) => setForm((f) => ({ ...f, [k]: v }));

  const create = useMutation({
    mutationFn: () =>
      api<IssueDetail>("/api/issues/", {
        method: "POST",
        json: {
          ...form, status: startStatus, project: Number(project), priority: Number(form.priority),
          assignee: form.assignee ? Number(form.assignee) : null,
          module: form.module ? Number(form.module) : null,
          parent: parent?.id ?? null,
          start_date: form.start_date || null,
          due_date: form.due_date || null,
          estimate_hours: form.estimate_hours || null,
          story_points: form.story_points ? Number(form.story_points) : null,
          collaborators,
        },
      }),
    onSuccess: (issue) => {
      ["issues", "dashboard", "projects", "issue", "workload"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast.success(`${issue.key} created`, { description: issue.title, action: { label: "Open", onClick: () => navigate(`/issues/${issue.id}`) } });
      onCreated?.(issue);
      setForm(another ? { ...blank, type: form.type, assignee: form.assignee, module: form.module } : blank);
      setCollaborators(another ? collaborators : []);
      if (!another) onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(Object.fromEntries(Object.keys(err.data).map((k) => [k, err.field(k) ?? ""])));
      toast.error((err as Error).message);
    },
  });

  return (
    <Modal open={open} onClose={onClose} title={parent ? `Add a subtask to ${parent.key}` : "Create issue"} width="max-w-2xl">
      {projects && projects.length === 0 ? (
        <p className="text-sm text-slate-600">
          {allProjects?.length ? "You aren't a member of any project you can add issues to. Ask a project admin to add you."
            : "There are no projects yet. A project admin needs to create one first."}
        </p>
      ) : (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }} className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Project" htmlFor="ci-project" error={errors.project}>
              <Select id="ci-project" value={project} onChange={setProject} options={projectOptions(projects)} required
                placeholder="Choose a project" disabled={!!parent} />
            </Field>
            <Field label="Type" htmlFor="ci-type">
              <Select id="ci-type" value={form.type} onChange={(v) => setForm((f) => ({ ...f, type: v as IssueType }))} options={typeOptions(false)} />
            </Field>
            <Field label="Module" htmlFor="ci-module" error={errors.module}>
              <Select id="ci-module" value={form.module} onChange={pick("module")} disabled={!current?.modules.length}
                options={[{ value: "", label: current?.modules.length ? "No module" : "No modules yet" }, ...moduleOptions(current?.modules)]} />
            </Field>
          </div>
          {!parent && (
            <p className="-mt-2 flex items-center gap-1.5 text-xs text-slate-500">
              <BugIcon size={13} className="text-rose-500" /> Found a bug?
              <Link to={`/bugs/new${project ? `?project=${project}` : ""}`} onClick={onClose} className="font-medium text-brand-600 hover:underline">
                Report it with steps, environment and evidence →</Link>
            </p>
          )}
          <Field label="Title" htmlFor="ci-title" error={errors.title}>
            <input id="ci-title" className="input" value={form.title} onChange={set("title")} required autoFocus placeholder="What needs to be done?" />
          </Field>
          <Field label="Description" htmlFor="ci-desc">
            <textarea id="ci-desc" className="input min-h-24" value={form.description} onChange={set("description")} placeholder="Details, acceptance criteria, links…" />
          </Field>
          <div className="grid gap-4 sm:grid-cols-3">
            <Field label="Assignee" htmlFor="ci-assignee" error={errors.assignee}>
              <Select id="ci-assignee" value={form.assignee} onChange={pick("assignee")}
                options={[unassignedOption, ...peopleOptions(people)]} searchable />
            </Field>
            <Field label="Priority" htmlFor="ci-priority">
              <Select id="ci-priority" value={form.priority} onChange={pick("priority")} options={priorityOptions()} />
            </Field>
            <Field label="Estimate (hours)" htmlFor="ci-est" error={errors.estimate_hours}>
              <input id="ci-est" type="number" min={0} step={0.5} className="input" value={form.estimate_hours} onChange={set("estimate_hours")} placeholder="—" />
            </Field>
            <Field label="Start date" htmlFor="ci-start" error={errors.start_date}>
              <DatePicker id="ci-start" value={form.start_date} onChange={pick("start_date")} placeholder="Not set" />
            </Field>
            <Field label="Due date" htmlFor="ci-due" error={errors.due_date}>
              <DatePicker id="ci-due" value={form.due_date} onChange={pick("due_date")} shortcuts placeholder="No due date" />
            </Field>
            <Field label="Labels" htmlFor="ci-labels">
              <input id="ci-labels" className="input" value={form.labels} onChange={set("labels")} placeholder="frontend, urgent" />
            </Field>
          </div>
          {user?.permissions.manage_issues && !!assignable?.length && (
            <div>
              <span className="label">Collaborators <span className="font-normal text-slate-400">(optional, people helping the assignee)</span></span>
              <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                {assignable.filter((p) => String(p.id) !== form.assignee).map((p) => {
                  const on = collaborators.includes(p.id);
                  return (
                    <button type="button" key={p.id} onClick={() => setCollaborators((c) => (on ? c.filter((x) => x !== p.id) : [...c, p.id]))}
                      className={`chip cursor-pointer py-1 ${on ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-700 hover:bg-slate-200"}`}>{p.full_name}</button>
                  );
                })}
              </div>
            </div>
          )}
          {errors.collaborators && <p className="text-xs text-red-600">{errors.collaborators}</p>}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
            <Checkbox checked={another} onChange={setAnother} label="Create another" />
            <div className="flex items-center gap-2">
              {startStatus && <span className="hidden text-xs text-slate-400 sm:inline">Starts in {STATUS_META[startStatus].label}</span>}
              <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
              <button className="btn-primary" disabled={create.isPending || !project}>{create.isPending ? "Creating…" : "Create"}</button>
            </div>
          </div>
        </form>
      )}
    </Modal>
  );
}
