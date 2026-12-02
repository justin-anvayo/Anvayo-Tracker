// Timesheet review pieces: the history and comment thread, and the administrator's audited
// reopen / correct tools for locked weeks.
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, History, MessageSquare, Plus, RotateCcw, Send, Undo2, Wrench, XCircle } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../api";
import { addDaysISO, fmtMinutes, fromISODate, parseDuration } from "../lib/time";
import type { EntrySnapshot, TimeEntry, TimesheetEvent, Week } from "../types";
import { timeAgo } from "../util";
import Select from "./Select";
import { Field, Modal } from "./ui";

const ICON: Record<TimesheetEvent["action"], { icon: ReactNode; tone: string }> = {
  submitted: { icon: <Send size={13} />, tone: "bg-blue-50 text-blue-600" },
  withdrawn: { icon: <Undo2 size={13} />, tone: "bg-slate-100 text-slate-500" },
  approved: { icon: <CheckCircle2 size={13} />, tone: "bg-emerald-50 text-emerald-600" },
  returned: { icon: <XCircle size={13} />, tone: "bg-red-50 text-red-600" },
  comment: { icon: <MessageSquare size={13} />, tone: "bg-slate-100 text-slate-600" },
  reopened: { icon: <RotateCcw size={13} />, tone: "bg-orange-50 text-orange-600" },
  corrected: { icon: <Wrench size={13} />, tone: "bg-violet-50 text-violet-600" },
};

const day = (iso: string) => fromISODate(iso).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

function describe(c: TimesheetEvent["changes"][number]) {
  const b = c.before, a = c.after;
  const what = (e: EntrySnapshot) => `${day(e.date)} · ${e.issue_key ?? e.description ?? "entry"}`;
  if (c.op === "add" && a) return <>Added {fmtMinutes(a.minutes)} on {what(a)}{a.billable ? "" : " (non-billable)"}</>;
  if (c.op === "delete" && b) return <>Removed {fmtMinutes(b.minutes)} on {what(b)}</>;
  if (c.op === "change" && a && b) {
    const diffs: string[] = [];
    if (a.minutes !== b.minutes) diffs.push(`${fmtMinutes(b.minutes)} → ${fmtMinutes(a.minutes)}`);
    if (a.date !== b.date) diffs.push(`${day(b.date)} → ${day(a.date)}`);
    if (a.billable !== b.billable) diffs.push(a.billable ? "now billable" : "now non-billable");
    if (a.description !== b.description) diffs.push("description changed");
    if (a.issue !== b.issue) diffs.push(`issue ${b.issue_key ?? "none"} → ${a.issue_key ?? "none"}`);
    return <>Changed {what(b)}: {diffs.join(", ") || "no visible change"}</>;
  }
  return null;
}

/** The week's history (submissions, decisions, comments, corrections) with a comment box. */
export function TimesheetHistory({ data, refresh }: { data: Week; refresh: () => void }) {
  const [body, setBody] = useState("");
  const comment = useMutation({
    mutationFn: () => api(`/api/time/timesheets/${data.timesheet!.id}/comments/`, { method: "POST", json: { body } }),
    onSuccess: () => { setBody(""); refresh(); },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!data.timesheet && !data.events.length) return null;
  return (
    <section className="card overflow-hidden">
      <h2 className="flex items-center gap-2 border-b border-slate-100 px-5 py-3 font-semibold"><History size={16} className="text-slate-400" /> History and comments</h2>
      <ol className="space-y-3 px-5 py-4">
        {data.events.length === 0 && <li className="text-sm text-slate-500">Nothing yet.</li>}
        {data.events.map((e) => (
          <li key={e.id} className="flex gap-3">
            <span className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full ${ICON[e.action].tone}`}>{ICON[e.action].icon}</span>
            <div className="min-w-0 flex-1 text-sm">
              <p>
                <b className="font-semibold">{e.actor_detail?.full_name ?? "Someone"}</b>{" "}
                <span className="text-slate-600">{e.action === "comment" ? "commented" : e.action_display.toLowerCase()}</span>
                <span className="ml-1.5 text-xs text-slate-400" title={new Date(e.created_at).toLocaleString()}>{timeAgo(e.created_at)}</span>
              </p>
              {e.text && <p className={`mt-0.5 whitespace-pre-line ${e.action === "comment" ? "rounded-lg bg-slate-50 px-3 py-2 text-slate-700" : "text-slate-600"}`}>{e.text}</p>}
              {e.action === "corrected" && e.changes.length > 0 && (
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-xs text-slate-600">{e.changes.map((c, i) => <li key={i}>{describe(c)}</li>)}</ul>
              )}
            </div>
          </li>
        ))}
      </ol>
      {data.can_comment && (
        <form className="flex items-start gap-2 border-t border-slate-100 px-5 py-3" onSubmit={(e: FormEvent) => { e.preventDefault(); if (body.trim()) comment.mutate(); }}>
          <textarea className="input min-h-10 flex-1" rows={1} value={body} onChange={(e) => setBody(e.target.value)} placeholder="Add a comment for the employee and their approver…" />
          <button className="btn-primary" disabled={!body.trim() || comment.isPending}>Comment</button>
        </form>
      )}
    </section>
  );
}

/** Administrator: send an approved week back to the employee, with a recorded reason. */
export function ReopenModal({ open, data, onClose, refresh }: { open: boolean; data: Week; onClose: () => void; refresh: () => void }) {
  const [reason, setReason] = useState("");
  useEffect(() => { if (open) setReason(""); }, [open]);
  const go = useMutation({
    mutationFn: () => api(`/api/time/timesheets/${data.timesheet!.id}/reopen/`, { method: "POST", json: { reason } }),
    onSuccess: () => { toast.success("Reopened. The employee and the approver were told."); refresh(); onClose(); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <Modal open={open} onClose={onClose} title="Reopen approved timesheet">
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); go.mutate(); }}>
        <p className="text-sm text-slate-600">The week goes back to the employee as “returned for correction”. They fix it and submit again for approval. Recorded in the history.</p>
        <Field label="Reason (shown to the employee)" htmlFor="reopen-reason">
          <textarea id="reopen-reason" className="input" rows={3} required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Payroll found Wednesday missing" />
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={go.isPending}><RotateCcw size={15} /> Reopen</button>
        </div>
      </form>
    </Modal>
  );
}

interface Row { id?: number; date: string; time: string; billable: boolean; description: string; label: string; remove: boolean; original?: TimeEntry }

/** Administrator: correct entries of a locked week directly. All changes in one audited step. */
export function CorrectModal({ open, data, onClose, refresh }: { open: boolean; data: Week; onClose: () => void; refresh: () => void }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (!open) return;
    setReason("");
    setRows(data.entries.map((e) => ({
      id: e.id, date: e.date, time: fmtMinutes(e.minutes), billable: e.billable, description: e.description,
      label: e.issue_key ? `${e.issue_key} ${e.issue_title ?? ""}` : e.description || e.project_name || "Entry", remove: false, original: e,
    })));
  }, [open, data]);

  const changes = rows.flatMap((r): Record<string, unknown>[] => {
    const minutes = parseDuration(r.time);
    if (!r.original) return minutes ? [{ op: "add", date: r.date, minutes, description: r.description, billable: r.billable }] : [];
    if (r.remove) return [{ op: "delete", id: r.id }];
    const o = r.original, patch: Record<string, unknown> = {};
    if (minutes && minutes !== o.minutes) patch.minutes = minutes;
    if (r.billable !== o.billable) patch.billable = r.billable;
    if (r.date !== o.date) patch.date = r.date;
    if (!o.issue && r.description !== o.description) patch.description = r.description;
    return Object.keys(patch).length ? [{ op: "change", id: r.id, ...patch }] : [];
  });
  const invalid = rows.some((r) => !r.remove && !parseDuration(r.time) && (r.original || r.time));

  const go = useMutation({
    mutationFn: () => api(`/api/time/timesheets/${data.timesheet!.id}/correct/`, { method: "POST", json: { reason, changes } }),
    onSuccess: () => { toast.success(`${changes.length} change${changes.length > 1 ? "s" : ""} saved and recorded.`); refresh(); onClose(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const days = Array.from({ length: 7 }, (_, i) => addDaysISO(data.week_start, i));
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <Modal open={open} onClose={onClose} title="Correct locked timesheet" width="max-w-3xl">
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); go.mutate(); }}>
        <p className="text-sm text-slate-600">Changes apply without unlocking the week. Each one is recorded with the value before and after, and the employee and approver are told.</p>
        <div className="max-h-80 overflow-y-auto rounded-xl ring-1 ring-slate-200">
          <table className="w-full text-sm">
            <thead className="sticky top-0 bg-slate-50 text-xs text-slate-500"><tr><th className="th">Entry</th><th className="th w-36">Day</th><th className="th w-24">Time</th><th className="th w-24">Billable</th><th className="th w-20 text-right">Remove</th></tr></thead>
            <tbody className="divide-y divide-slate-100">
              {rows.map((r, i) => (
                <tr key={r.id ?? `new-${i}`} className={r.remove ? "opacity-40" : ""}>
                  <td className="td">
                    {r.original ? <span className="line-clamp-1">{r.label}</span>
                      : <input className="input h-8" placeholder="What was done" required value={r.description} onChange={(e) => set(i, { description: e.target.value })} />}
                  </td>
                  <td className="td">
                    <Select aria-label="Day" value={r.date} onChange={(v) => set(i, { date: v })} options={days.map((d) => ({ value: d, label: day(d) }))} />
                  </td>
                  <td className="td">
                    <input className={`input h-8 ${!r.remove && !parseDuration(r.time) ? "ring-red-300" : ""}`} value={r.time} onChange={(e) => set(i, { time: e.target.value })} placeholder="1h 30m" aria-label="Time" />
                  </td>
                  <td className="td"><input type="checkbox" aria-label="Billable" checked={r.billable} onChange={(e) => set(i, { billable: e.target.checked })} /></td>
                  <td className="td text-right">
                    {r.original
                      ? <input type="checkbox" aria-label="Remove entry" checked={r.remove} onChange={(e) => set(i, { remove: e.target.checked })} />
                      : <button type="button" className="text-xs text-slate-400 hover:text-red-600" onClick={() => setRows(rows.filter((_, j) => j !== i))}>Discard</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <button type="button" className="btn-ghost h-8 text-sm" onClick={() => setRows([...rows, { date: data.week_start, time: "", billable: true, description: "", label: "", remove: false }])}>
          <Plus size={14} /> Add an entry
        </button>
        <Field label="Reason for the correction (recorded, shown to the employee)" htmlFor="corr-reason">
          <textarea id="corr-reason" className="input" rows={2} required minLength={5} value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Client call on Thursday was non-billable" />
        </Field>
        <div className="flex items-center justify-end gap-2">
          <span className="mr-auto text-xs text-slate-500">{changes.length} change{changes.length === 1 ? "" : "s"}</span>
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={go.isPending || !changes.length || invalid}><Wrench size={15} /> Save correction</button>
        </div>
      </form>
    </Modal>
  );
}

