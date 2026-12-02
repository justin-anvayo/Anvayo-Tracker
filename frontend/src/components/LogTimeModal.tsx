import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Trash2 } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { useConfirm } from "../confirm";
import { formatDate } from "../util";
import { useProjects } from "../lib/queries";
import { fmtMinutes, parseDuration, todayISO } from "../lib/time";
import type { Issue, Page, TimeEntry } from "../types";
import { Checkbox } from "./controls";
import DatePicker from "./DatePicker";
import { projectOptions } from "./options";
import Select from "./Select";
import { Field, Modal, TypeIcon } from "./ui";

interface Props {
  open: boolean;
  onClose: () => void;
  /** Pre-selects an issue (e.g. from the issue page). */
  issue?: Pick<Issue, "id" | "key" | "title">;
  date?: string;
  entry?: TimeEntry | null;
}

const QUICK = [30, 60, 120, 240, 480];

export default function LogTimeModal({ open, onClose, issue, date, entry }: Props) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const { data: projects } = useProjects();
  const { data: issues } = useQuery({
    queryKey: ["issues", "picker"],
    queryFn: () => api<Page<Issue>>("/api/issues/?page_size=300&status__in=backlog,todo,in_progress,in_review,blocked,done&ordering=-updated_at"),
    enabled: open && !issue,
    staleTime: 60_000,
  });
  const [issueId, setIssueId] = useState("");
  const [projectId, setProjectId] = useState("");
  const [day, setDay] = useState(todayISO());
  const [duration, setDuration] = useState("");
  const [description, setDescription] = useState("");
  const [billable, setBillable] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!open) return;
    setErrors({});
    setIssueId(String(entry?.issue ?? issue?.id ?? ""));
    setProjectId(String(entry?.project ?? ""));
    setDay(entry?.date ?? date ?? todayISO());
    setDuration(entry ? fmtMinutes(entry.minutes) : "");
    setDescription(entry?.description ?? "");
    setBillable(entry?.billable ?? true);
  }, [open, entry, issue, date]);

  const minutes = parseDuration(duration);

  const done = (msg: string) => {
    ["time", "issues", "issue", "dashboard"].forEach((k) => qc.invalidateQueries({ queryKey: [k] }));
    toast.success(msg);
    onClose();
  };
  const fail = (err: unknown) => {
    if (err instanceof ApiError) setErrors(Object.fromEntries(Object.keys(err.data).map((k) => [k, err.field(k) ?? ""])));
    toast.error((err as Error).message);
  };

  const save = useMutation({
    mutationFn: () =>
      api<TimeEntry>(entry ? `/api/time/entries/${entry.id}/` : "/api/time/entries/", {
        method: entry ? "PATCH" : "POST",
        json: {
          issue: issueId ? Number(issueId) : null,
          project: !issueId && projectId ? Number(projectId) : null,
          date: day, minutes, description, billable,
        },
      }),
    onSuccess: () => done(entry ? "Time entry updated." : `Logged ${fmtMinutes(minutes ?? 0)}.`),
    onError: fail,
  });

  const remove = useMutation({
    mutationFn: () => api(`/api/time/entries/${entry!.id}/`, { method: "DELETE" }),
    onSuccess: () => done("Time entry deleted."),
    onError: fail,
  });

  const issueOptions = [
    { value: "", label: "No issue (meeting, admin…)", icon: <Clock size={16} className="text-slate-400" /> },
    ...(issue ? [{ value: String(issue.id), label: `${issue.key} ${issue.title}` }] : []),
    ...(issues?.results ?? []).map((i) => ({ value: String(i.id), label: i.title, hint: `${i.key} · ${i.project_name}`, icon: <TypeIcon type={i.type} /> })),
  ];

  return (
    <Modal open={open} onClose={onClose} title={entry ? "Edit time entry" : "Log time"}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); if (!minutes) { setErrors({ minutes: "Enter a duration like 1h 30m" }); return; } save.mutate(); }}>
        <Field label="Issue" htmlFor="lt-issue" error={errors.issue}>
          <Select id="lt-issue" value={issueId} onChange={setIssueId} options={issueOptions} searchable disabled={!!issue && !entry} />
        </Field>
        {!issueId && (
          <Field label="Project (optional)" htmlFor="lt-project" error={errors.project}>
            <Select id="lt-project" value={projectId} onChange={setProjectId} clearable placeholder="Not tied to a project"
              options={projectOptions(projects)} />
          </Field>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Date" htmlFor="lt-date" error={errors.date}>
            <DatePicker id="lt-date" value={day} onChange={setDay} max={todayISO()} clearable={false} required />
          </Field>
          <Field label="Time spent" htmlFor="lt-dur" error={errors.minutes}>
            <div className="relative">
              <input id="lt-dur" className="input pr-20" placeholder="e.g. 1h 30m" value={duration} onChange={(e) => setDuration(e.target.value)} required autoFocus={!!issue} />
              <span className={`absolute right-3 top-1/2 -translate-y-1/2 text-xs font-semibold ${duration && !minutes ? "text-red-500" : "text-slate-400"}`}>
                {duration ? (minutes ? fmtMinutes(minutes) : "?") : ""}
              </span>
            </div>
          </Field>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {QUICK.map((m) => (
            <button key={m} type="button" onClick={() => setDuration(fmtMinutes(m))}
              className={`chip cursor-pointer py-1 ${minutes === m ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-brand-50 hover:text-brand-700"}`}>
              {fmtMinutes(m)}
            </button>
          ))}
        </div>
        <Field label="What did you work on?" htmlFor="lt-desc" error={errors.description}>
          <input id="lt-desc" className="input" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Code review, testing, client call…" />
        </Field>
        <Checkbox checked={billable} onChange={setBillable} label="Billable" description="Counts towards client-billable hours in reports." />
        <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-4">
          {entry ? (
            <button type="button" className="btn-ghost text-red-600 hover:bg-red-50" onClick={async () => {
              if (await confirm({ title: "Delete this time entry?", message: <><b>{fmtMinutes(entry.minutes)}</b> on {formatDate(entry.date)}{entry.issue_key ? ` · ${entry.issue_key}` : ""} will be removed.</>, tone: "danger", confirmText: "Delete entry" })) remove.mutate();
            }}>
              <Trash2 size={16} /> Delete
            </button>
          ) : <span />}
          <div className="flex gap-2">
            <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
            <button className="btn-primary" disabled={save.isPending}>{save.isPending ? "Saving…" : entry ? "Save" : "Log time"}</button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
