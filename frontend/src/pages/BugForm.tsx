import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Bug as BugIcon, Monitor } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { FileDrop } from "../components/Attachments";
import DatePicker from "../components/DatePicker";
import {
  environmentOptions, moduleOptions, peopleOptions, platformOptions, priorityOptions, projectOptions, severityOptions, unassignedOption,
} from "../components/options";
import Select from "../components/Select";
import { Avatar } from "../components/ui";
import { useAuth } from "../auth";
import { useAssignees, usePeople, useProjects } from "../lib/queries";
import { addDaysISO, todayISO } from "../lib/time";
import type { IssueDetail, Severity } from "../types";

/** QA bug registration: what happened, where, how to reproduce it, who fixes and who tests, and the evidence. */

const DUE_BY_SEVERITY: Record<Severity, number> = { critical: 1, major: 3, minor: 7, trivial: 14 };

const blank = {
  title: "", description: "", steps_to_reproduce: "", expected_result: "", actual_result: "",
  severity: "major" as Severity, priority: "3", environment: "staging", platform: "web",
  browser: "", browser_version: "", device: "", os: "", module: "", assignee: "", qa_owner: "",
  reported_on: todayISO(), due_date: addDaysISO(todayISO(), DUE_BY_SEVERITY.major), labels: "",
};

/** Best guess at this browser, for "Use this browser". */
function detectBrowser() {
  const ua = navigator.userAgent;
  const pick = (re: RegExp) => ua.match(re)?.[1] ?? "";
  const browser = /Edg\//.test(ua) ? ["Edge", pick(/Edg\/([\d.]+)/)] : /Firefox\//.test(ua) ? ["Firefox", pick(/Firefox\/([\d.]+)/)]
    : /Chrome\//.test(ua) ? ["Chrome", pick(/Chrome\/([\d.]+)/)] : /Safari\//.test(ua) ? ["Safari", pick(/Version\/([\d.]+)/)] : ["", ""];
  const os = /Mac OS X ([\d_]+)/.test(ua) ? `macOS ${pick(/Mac OS X ([\d_]+)/).replace(/_/g, ".")}` : /Windows NT ([\d.]+)/.test(ua) ? `Windows ${pick(/Windows NT ([\d.]+)/)}`
    : /Android ([\d.]+)/.test(ua) ? `Android ${pick(/Android ([\d.]+)/)}` : /Linux/.test(ua) ? "Linux" : "";
  return { browser: browser[0], browser_version: browser[1].split(".")[0], os };
}

export default function BugForm() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const { data: all } = useProjects();
  const projects = all?.filter((p) => p.can_work);
  const [project, setProject] = useState(params.get("project") ?? "");
  const current = projects?.find((p) => String(p.id) === project);
  const { data: members } = useAssignees(project || undefined);
  const { data: people } = usePeople();
  const [form, setForm] = useState({ ...blank, qa_owner: user?.permissions.verify_bugs ? String(user.id) : "" });
  const [dueTouched, setDueTouched] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const [caption, setCaption] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!project && projects?.length) setProject(String(projects[0].id));
  }, [projects, project]);
  useEffect(() => {
    if (form.module && current && !current.modules.some((m) => String(m.id) === form.module)) setForm((f) => ({ ...f, module: "" }));
    if (form.assignee && members && !members.some((m) => String(m.id) === form.assignee)) setForm((f) => ({ ...f, assignee: "" }));
  }, [current, members, form.module, form.assignee]);

  const canAssign = !!user?.permissions.manage_issues;
  const developers = canAssign ? members : members?.filter((m) => m.id === user?.id);
  // QA owner must be someone in QA on this project; the API checks the role.
  const qaChoices = (people ?? []).filter((p) => members?.some((m) => m.id === p.id));

  const pick = (k: keyof typeof blank) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const text = (k: keyof typeof blank) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => pick(k)(e.target.value);
  const setSeverity = (v: string) => setForm((f) => ({
    ...f, severity: v as Severity,
    priority: v === "critical" ? "5" : v === "major" && f.priority === "3" ? "4" : f.priority,
    due_date: dueTouched ? f.due_date : addDaysISO(todayISO(), DUE_BY_SEVERITY[v as Severity]),
  }));

  const save = useMutation({
    mutationFn: () => {
      const body = new FormData();
      body.append("project", project);
      Object.entries(form).forEach(([k, v]) => body.append(k, v));
      files.forEach((f) => body.append("files", f));
      if (caption.trim()) body.append("caption", caption.trim());
      return api<IssueDetail>("/api/bugs/", { method: "POST", body });
    },
    onSuccess: (bug) => {
      ["issues", "bugs", "dashboard", "projects"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
      toast.success(`${bug.bug?.code} reported`, {
        description: bug.assignee_detail ? `${bug.assignee_detail.full_name} has been notified.` : "Assign a developer when you know who should fix it.",
      });
      navigate(`/issues/${bug.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(Object.fromEntries(Object.keys(err.data).map((k) => [k, err.field(k) ?? ""])));
      toast.error((err as Error).message);
    },
  });

  return (
    <div className="mx-auto max-w-4xl">
      <Link to="/bugs" className="inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800"><ArrowLeft size={16} /> Bugs</Link>
      <div className="mb-5 mt-2 flex items-center gap-3">
        <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-rose-50 text-rose-600"><BugIcon size={22} /></span>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Report a bug</h1>
          <p className="text-sm text-slate-500">It gets a BUG ID automatically. The developer you pick is notified right away.</p>
        </div>
      </div>

      <form className="card divide-y divide-slate-100" onSubmit={(e: FormEvent) => { e.preventDefault(); setErrors({}); save.mutate(); }}>
        <Section title="What's wrong">
          <div className="grid gap-4 sm:grid-cols-2">
            <Box label="Project" error={errors.project}>
              <Select id="b-project" value={project} onChange={setProject} options={projectOptions(projects)} required placeholder="Choose a project" />
            </Box>
            <Box label="Module" error={errors.module}>
              <Select id="b-module" value={form.module} onChange={pick("module")} disabled={!current?.modules.length}
                options={[{ value: "", label: current?.modules.length ? "Not sure" : "This project has no modules" }, ...moduleOptions(current?.modules)]} />
            </Box>
          </div>
          <Box label="Bug title" error={errors.title}>
            <input className="input" value={form.title} onChange={text("title")} required autoFocus placeholder="Checkout button does nothing on Safari" />
          </Box>
          <Box label="Description" hint="Optional: context, how often it happens, who is affected.">
            <textarea className="input min-h-20" value={form.description} onChange={text("description")} />
          </Box>
          <Box label="Steps to reproduce" error={errors.steps_to_reproduce}>
            <textarea className="input min-h-28 font-mono text-xs" value={form.steps_to_reproduce} onChange={text("steps_to_reproduce")} required
              placeholder={"1. Log in as a customer\n2. Add any item to the cart\n3. Click Pay"} />
          </Box>
          <div className="grid gap-4 sm:grid-cols-2">
            <Box label="Expected result"><textarea className="input min-h-20" value={form.expected_result} onChange={text("expected_result")} placeholder="The payment page opens" /></Box>
            <Box label="Actual result" error={errors.actual_result}>
              <textarea className="input min-h-20" value={form.actual_result} onChange={text("actual_result")} required placeholder="Nothing happens; console shows a TypeError" />
            </Box>
          </div>
        </Section>

        <Section title="How bad">
          <div className="grid gap-4 sm:grid-cols-3">
            <Box label="Severity" hint="How badly it breaks things."><Select value={form.severity} onChange={setSeverity} options={severityOptions()} /></Box>
            <Box label="Priority" hint="How soon to fix it."><Select value={form.priority} onChange={pick("priority")} options={priorityOptions()} /></Box>
            <Box label="Due date" error={errors.due_date} hint={dueTouched ? undefined : "Suggested from severity."}>
              <DatePicker value={form.due_date} onChange={(v) => { setDueTouched(true); pick("due_date")(v); }} shortcuts placeholder="No due date" />
            </Box>
          </div>
        </Section>

        <Section title="Where" action={form.platform === "web" && (
          <button type="button" className="btn-ghost h-7 px-2 text-xs" onClick={() => setForm((f) => ({ ...f, ...detectBrowser() }))}><Monitor size={14} /> Use this browser</button>
        )}>
          <div className="grid gap-4 sm:grid-cols-4">
            <Box label="Environment"><Select value={form.environment} onChange={pick("environment")} options={environmentOptions()} /></Box>
            <Box label="Platform"><Select value={form.platform} onChange={pick("platform")} options={platformOptions()} /></Box>
            {form.platform === "web" ? (
              <>
                <Box label="Browser"><input className="input" value={form.browser} onChange={text("browser")} placeholder="Chrome" /></Box>
                <Box label="Browser version"><input className="input" value={form.browser_version} onChange={text("browser_version")} placeholder="131" /></Box>
              </>
            ) : (
              <div className="sm:col-span-2"><Box label="Device"><input className="input" value={form.device} onChange={text("device")} placeholder={form.platform === "ios" ? "iPhone 15 Pro" : "Pixel 8"} /></Box></div>
            )}
            <div className="sm:col-span-2"><Box label="Operating system"><input className="input" value={form.os} onChange={text("os")} placeholder={form.platform === "web" ? "macOS 15.1" : form.platform === "ios" ? "iOS 18.1" : "Android 15"} /></Box></div>
            {form.platform === "web" && <div className="sm:col-span-2"><Box label="Device (optional)"><input className="input" value={form.device} onChange={text("device")} placeholder="MacBook Air, 1440×900" /></Box></div>}
          </div>
        </Section>

        <Section title="Who">
          <div className="grid gap-4 sm:grid-cols-3">
            <Box label="Developer to fix it" error={errors.assignee} hint={canAssign ? "Gets notified straight away." : "Only QA and managers assign other people."}>
              <Select value={form.assignee} onChange={pick("assignee")} searchable options={[unassignedOption, ...peopleOptions(developers)]} />
            </Box>
            <Box label="QA engineer" error={errors.qa_owner} hint="Tests the fix and closes the bug.">
              <Select value={form.qa_owner} onChange={pick("qa_owner")} searchable
                options={[{ value: "", label: "Anyone in QA", icon: <Avatar size={22} /> }, ...peopleOptions(qaChoices)]} />
            </Box>
            <Box label="Found on"><DatePicker value={form.reported_on} onChange={pick("reported_on")} clearable={false} /></Box>
          </div>
          <Box label="Labels"><input className="input" value={form.labels} onChange={text("labels")} placeholder="regression, checkout" /></Box>
        </Section>

        <Section title="Evidence">
          <FileDrop files={files} onChange={setFiles} hint="Screenshots, screen recordings, console logs, HAR files. Images up to 20 MB, videos up to 100 MB." />
          {files.length > 0 && <input className="input" value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="What do these show? (optional)" />}
          {errors.files && <p className="text-xs text-red-600">{errors.files}</p>}
        </Section>

        <div className="flex items-center justify-end gap-2 px-6 py-4">
          <Link to="/bugs" className="btn-secondary">Cancel</Link>
          <button className="btn-primary" disabled={save.isPending || !project}>{save.isPending ? "Reporting…" : "Report bug"}</button>
        </div>
      </form>
    </div>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="space-y-4 p-6">
      <div className="flex items-center"><h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">{title}</h2><span className="ml-auto">{action}</span></div>
      {children}
    </section>
  );
}

function Box({ label, error, hint, children }: { label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <span className="label">{label}</span>
      {children}
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
