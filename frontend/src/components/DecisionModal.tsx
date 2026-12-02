import { Check, X } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { Modal } from "./ui";

/** Approve / reject with an optional note (required when rejecting). */
/** Approve / reject with a note: required when rejecting, or when `noteRequired` (e.g. exceptional approvals). */
export default function DecisionModal({ open, mode, title, summary, busy, onClose, onConfirm, noteRequired = false, noteHint }: {
  open: boolean; mode: "approve" | "reject"; title: string; summary?: ReactNode; busy?: boolean;
  onClose: () => void; onConfirm: (note: string) => void; noteRequired?: boolean; noteHint?: ReactNode;
}) {
  const [note, setNote] = useState("");
  useEffect(() => { if (open) setNote(""); }, [open]);
  const reject = mode === "reject";
  return (
    <Modal open={open} onClose={onClose} title={title}>
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); onConfirm(note.trim()); }}>
        {summary && <div className="rounded-xl bg-slate-50 p-4 text-sm text-slate-700">{summary}</div>}
        <div>
          <label className="label" htmlFor="decision-note">{reject ? "Reason (shown to them)" : noteRequired ? "Reason for this exceptional approval (recorded)" : "Note (optional)"}</label>
          {noteHint && <p className="mb-1.5 text-xs text-amber-700">{noteHint}</p>}
          <textarea id="decision-note" className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} required={reject || noteRequired} autoFocus
            placeholder={reject ? "e.g. Please split the hours by issue" : "e.g. Enjoy your break!"} />
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className={reject ? "btn bg-red-600 text-white hover:bg-red-700" : "btn-primary"} disabled={busy}>
            {reject ? <><X size={16} /> Reject</> : <><Check size={16} /> Approve</>}
          </button>
        </div>
      </form>
    </Modal>
  );
}
