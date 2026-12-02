// Bug-only parts of the issue page: lifecycle bar, QA actions and the reproduction details.
import { useMutation } from "@tanstack/react-query";
import { CheckCircle2, ClipboardCheck, Copy, FlaskConical, Hammer, Play, RotateCcw, ThumbsDown, Wrench, XCircle } from "lucide-react";
import { FormEvent, ReactNode, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { BUG_STATUS_META } from "../lib/meta";
import type { BugState, IssueDetail } from "../types";
import { formatDate, timeAgo } from "../util";
import { Field, Modal } from "./ui";

const ACTIONS: Record<BugState, { label: string; icon: ReactNode; tone: string; ask?: "comment" | "fix" | "duplicate"; help?: string }> = {
  in_progress: { label: "Start work", icon: <Play size={15} />, tone: "btn-primary" },
  fixed: { label: "Mark fixed – send to QA", icon: <Wrench size={15} />, tone: "btn-primary", ask: "fix", help: "Tell QA what changed and what to test. They get notified." },
  under_qa: { label: "Start testing", icon: <FlaskConical size={15} />, tone: "btn-primary" },
  verified: { label: "Verify & close", icon: <CheckCircle2 size={15} />, tone: "btn-primary bg-emerald-600 hover:bg-emerald-700" },
  reopened: { label: "Reopen", icon: <RotateCcw size={15} />, tone: "btn-secondary text-orange-700", ask: "comment", help: "Say what still fails. Attach new evidence below after reopening. The developer gets notified." },
  rejected: { label: "Not a bug", icon: <ThumbsDown size={15} />, tone: "btn-secondary", ask: "comment", help: "Explain why this is working as intended. QA can reopen it." },
  duplicate: { label: "Duplicate", icon: <Copy size={15} />, tone: "btn-secondary", ask: "duplicate", help: "Link the bug this repeats. Its history stays on the original." },
  cannot_reproduce: { label: "Can't reproduce", icon: <XCircle size={15} />, tone: "btn-secondary", ask: "comment", help: "Say what you tried (build, device, data). QA can reopen with more detail." },
  open: { label: "Open", icon: null, tone: "btn-secondary" },
  assigned: { label: "Assigned", icon: null, tone: "btn-secondary" },
};

const FLOW: BugState[] = ["open", "assigned", "in_progress", "fixed", "under_qa", "verified"];

/** Where the bug is on the main path, plus the moves this user may make. */
export function BugLifecycle({ issue, onSaved }: { issue: IssueDetail; onSaved: (i: IssueDetail) => void }) {
  const bug = issue.bug!;
  const [asking, setAsking] = useState<BugState | null>(null);
  const [comment, setComment] = useState("");
  const [fix, setFix] = useState(bug.fix_details);
  const [dup, setDup] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});

  const move = useMutation({
    mutationFn: (to: BugState) => api<IssueDetail>(`/api/bugs/${issue.id}/transition/`, {
      method: "POST", json: { to, comment, fix_details: fix, duplicate_of: dup },
    }),
    onSuccess: (saved, to) => {
      toast.success(`${bug.code} → ${BUG_STATUS_META[to].label}`);
      setAsking(null); setComment(""); setDup(""); setErrors({});
      onSaved(saved);
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(Object.fromEntries(Object.keys(err.data).map((k) => [k, err.field(k) ?? ""])));
      toast.error((err as Error).message);
    },
  });

  const go = (to: BugState) => (ACTIONS[to].ask ? setAsking(to) : move.mutate(to));
  const stepIndex = FLOW.indexOf(bug.status === "reopened" ? "assigned" : bug.status);
  const offPath = !FLOW.includes(bug.status) && bug.status !== "reopened";
  const primary = bug.allowed_moves.filter((m) => ACTIONS[m].tone.startsWith("btn-primary"));
  const secondary = bug.allowed_moves.filter((m) => !ACTIONS[m].tone.startsWith("btn-primary"));
  const why = waitingOn(issue);

  return (
    <div className="card p-5">
      <div className="mb-4 flex items-center gap-1 overflow-x-auto">
        {FLOW.map((s, i) => {
          const done = !offPath && i < stepIndex;
          const now = !offPath && i === stepIndex;
          return (
            <div key={s} className="flex min-w-0 flex-1 items-center gap-1">
              <div className={`flex min-w-0 flex-1 flex-col items-center gap-1 text-center`}>
                <span className={`h-2 w-full rounded-full ${done ? "bg-emerald-500" : now ? BUG_STATUS_META[s].dot : "bg-slate-200"}`} />
                <span className={`truncate text-[11px] ${now ? "font-bold text-slate-800" : done ? "text-slate-500" : "text-slate-400"}`}>{BUG_STATUS_META[s].short}</span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`chip ${BUG_STATUS_META[bug.status].chip}`}><span className={`h-1.5 w-1.5 rounded-full ${BUG_STATUS_META[bug.status].dot}`} />{bug.status_display}</span>
        {bug.reopen_count > 0 && <span className="chip bg-orange-50 text-orange-700">Reopened {bug.reopen_count}×</span>}
        {bug.duplicate_of_code && <Link to={`/issues/${bug.duplicate_of_issue}`} className="chip bg-slate-100 text-slate-600 hover:text-brand-700">Duplicate of {bug.duplicate_of_code}</Link>}
        <span className="text-xs text-slate-500">{why}</span>
      </div>
      {bug.allowed_moves.length > 0 && (
        <div className="mt-4 flex flex-wrap gap-2 border-t border-slate-100 pt-4">
          {primary.map((m) => <button key={m} className={`${ACTIONS[m].tone} h-9`} disabled={move.isPending} onClick={() => go(m)}>{ACTIONS[m].icon} {ACTIONS[m].label}</button>)}
          {secondary.map((m) => <button key={m} className={`${ACTIONS[m].tone} h-9`} disabled={move.isPending} onClick={() => go(m)}>{ACTIONS[m].icon} {ACTIONS[m].label}</button>)}
        </div>
      )}
      {bug.fix_details && (
        <div className="mt-4 rounded-xl bg-violet-50 px-4 py-3 text-sm">
          <p className="mb-1 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-violet-700"><Hammer size={13} /> Fix details
            {bug.fixed_at && <span className="font-normal normal-case tracking-normal text-violet-500">· {timeAgo(bug.fixed_at)}</span>}</p>
          <p className="whitespace-pre-wrap text-slate-700">{bug.fix_details}</p>
        </div>
      )}

      <Modal open={asking !== null} onClose={() => setAsking(null)} title={asking ? ACTIONS[asking].label : ""}>
        {asking && (
          <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); move.mutate(asking); }}>
            {ACTIONS[asking].help && <p className="text-sm text-slate-600">{ACTIONS[asking].help}</p>}
            {ACTIONS[asking].ask === "fix" && (
              <Field label="What was fixed" htmlFor="fix" error={errors.fix_details}>
                <textarea id="fix" className="input min-h-28" value={fix} onChange={(e) => setFix(e.target.value)} required autoFocus
                  placeholder="Root cause, the change, build or branch, and what QA should retest" />
              </Field>
            )}
            {ACTIONS[asking].ask === "duplicate" && (
              <Field label="Duplicate of" htmlFor="dup" error={errors.duplicate_of}>
                <input id="dup" className="input" value={dup} onChange={(e) => setDup(e.target.value)} required autoFocus placeholder="BUG-012" />
              </Field>
            )}
            <Field label={ACTIONS[asking].ask === "comment" ? "Reason" : "Comment (optional)"} htmlFor="why" error={errors.comment}>
              <textarea id="why" className="input min-h-20" value={comment} onChange={(e) => setComment(e.target.value)}
                required={ACTIONS[asking].ask === "comment"} autoFocus={ACTIONS[asking].ask === "comment"} />
            </Field>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button type="button" className="btn-secondary" onClick={() => setAsking(null)}>Cancel</button>
              <button className="btn-primary" disabled={move.isPending}>{ACTIONS[asking].label}</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}

function waitingOn(issue: IssueDetail) {
  const bug = issue.bug!;
  const dev = issue.assignee_detail?.full_name;
  const qa = bug.qa_owner_detail?.full_name ?? "QA";
  switch (bug.status) {
    case "open": return "Waiting for a developer to be assigned.";
    case "assigned": return `Waiting for ${dev ?? "the developer"} to start.`;
    case "reopened": return `Back with ${dev ?? "the developer"}.`;
    case "in_progress": return `${dev ?? "The developer"} is fixing it.`;
    case "fixed": return `Waiting for ${qa} to test the fix.`;
    case "under_qa": return `${qa} is testing the fix.`;
    case "verified": return bug.closed_at ? `Closed ${formatDate(bug.closed_at.slice(0, 10))}.` : "Closed.";
    default: return "Closed without a fix. QA or the reporter can reopen it.";
  }
}

/** Steps, expected and actual result. Editable in place by people who can edit the bug. */
export function BugReproduction({ issue, canEdit, onSave }: { issue: IssueDetail; canEdit: boolean; onSave: (patch: Record<string, string>) => void }) {
  const bug = issue.bug!;
  return (
    <div className="card divide-y divide-slate-100">
      <EditableBlock title="Steps to reproduce" icon={<ClipboardCheck size={15} />} value={bug.steps_to_reproduce} canEdit={canEdit}
        onSave={(v) => onSave({ steps_to_reproduce: v })} mono />
      <div className="grid divide-y divide-slate-100 sm:grid-cols-2 sm:divide-x sm:divide-y-0">
        <EditableBlock title="Expected result" value={bug.expected_result} canEdit={canEdit} onSave={(v) => onSave({ expected_result: v })} tone="text-emerald-700" />
        <EditableBlock title="Actual result" value={bug.actual_result} canEdit={canEdit} onSave={(v) => onSave({ actual_result: v })} tone="text-red-700" />
      </div>
    </div>
  );
}

function EditableBlock({ title, icon, value, canEdit, onSave, tone = "text-slate-500", mono }: {
  title: string; icon?: ReactNode; value: string; canEdit: boolean; onSave: (v: string) => void; tone?: string; mono?: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  return (
    <section className="px-5 py-4">
      <h3 className={`mb-1.5 flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider ${tone}`}>{icon}{title}</h3>
      {editing ? (
        <div>
          <textarea className={`input min-h-28 ${mono ? "font-mono text-xs" : ""}`} value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus />
          <div className="mt-2 flex gap-2">
            <button className="btn-primary h-8 px-3" onClick={() => { onSave(draft); setEditing(false); }}>Save</button>
            <button className="btn-secondary h-8 px-3" onClick={() => { setDraft(value); setEditing(false); }}>Cancel</button>
          </div>
        </div>
      ) : (
        <div onClick={() => canEdit && (setDraft(value), setEditing(true))}
          className={`min-h-10 whitespace-pre-wrap rounded-lg text-sm leading-relaxed text-slate-700 ${canEdit ? "-mx-2 cursor-text px-2 py-1 hover:bg-slate-50" : ""}`}>
          {value || <span className="text-slate-400">{canEdit ? "Click to add…" : "Not given."}</span>}
        </div>
      )}
    </section>
  );
}
