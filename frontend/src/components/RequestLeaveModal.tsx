import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Paperclip, ShieldAlert } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { todayISO } from "../lib/time";
import type { LeaveBalance, LeavePolicy, LeavePreview } from "../types";
import { FileDrop } from "./Attachments";
import { Checkbox } from "./controls";
import DatePicker from "./DatePicker";
import Select from "./Select";
import { Field, Modal } from "./ui";

/** Waits until the value stops changing, so the server check runs once per edit, not per keystroke. */
function useDebounced<T>(value: T, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export default function RequestLeaveModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const [type, setType] = useState("");
  const [start, setStart] = useState(todayISO());
  const [end, setEnd] = useState(todayISO());
  const [half, setHalf] = useState(false);
  const [part, setPart] = useState<"first" | "second">("first");
  const [reason, setReason] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const year = start.slice(0, 4);

  const { data: bal } = useQuery({
    queryKey: ["leave", "balances", year],
    queryFn: () => api<{ balances: LeaveBalance[] }>(`/api/leave/balances/?year=${year}`),
    enabled: open,
  });
  const { data: policy } = useQuery({ queryKey: ["leave", "policy"], queryFn: () => api<LeavePolicy>("/api/leave/policy/"), enabled: open });

  useEffect(() => {
    if (open) {
      setErrors({}); setReason(""); setHalf(false); setPart("first"); setFiles([]); setStart(todayISO()); setEnd(todayISO());
    }
  }, [open]);
  useEffect(() => {
    if (open && !type && bal?.balances.length) setType(String(bal.balances[0].leave_type));
  }, [open, bal, type]);
  useEffect(() => { if (end < start) setEnd(start); }, [start, end]);

  const chosen = bal?.balances.find((b) => String(b.leave_type) === type);
  const single = start === end;
  const halfAllowed = single && !!policy?.half_day_enabled && !!chosen?.allow_half_day;
  const isHalf = half && halfAllowed;

  // Ask the server: days, hard problems, policy exceptions and who it goes to. Same rules as submitting.
  const probe = useDebounced(JSON.stringify({ type, start, end, isHalf, part, reasonGiven: !!reason.trim(), docs: files.length }));
  const { data: preview } = useQuery({
    queryKey: ["leave", "preview", probe],
    enabled: open && !!type && !!start && !!end && end >= start,
    queryFn: () => api<LeavePreview>("/api/leave/requests/preview/", {
      method: "POST",
      json: { leave_type: Number(type), start_date: start, end_date: end, half_day: isHalf, half_day_part: isHalf ? part : "", reason: reason.trim() ? "x" : "", documents: files.length },
    }),
    placeholderData: (prev) => prev,
  });

  const submit = useMutation({
    mutationFn: () => {
      const body = new FormData();
      body.append("leave_type", type);
      body.append("start_date", start);
      body.append("end_date", end);
      body.append("half_day", String(isHalf));
      if (isHalf) body.append("half_day_part", part);
      body.append("reason", reason);
      files.forEach((f) => body.append("documents", f));
      return api("/api/leave/requests/", { method: "POST", body });
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["leave"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["workspace"] });
      toast.success(`Leave requested. ${preview?.routed_to ?? "Your approver"} ${preview?.routed_to?.includes(" and ") ? "have" : "has"} been notified.`);
      onClose();
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(Object.fromEntries(Object.keys(err.data).map((k) => [k, err.field(k) ?? ""])));
      toast.error((err as Error).message);
    },
  });

  const days = preview?.days ?? 0;
  const left = chosen?.remaining;
  const after = left != null ? left - days : null;
  const err = { ...preview?.errors, ...errors };
  delete err.documents; // shown with the upload box
  const docNeeded = !!preview?.document_required;
  const docMissing = docNeeded && files.length === 0;
  const blocking = Object.keys(preview?.errors ?? {}).length > 0 || docMissing;

  return (
    <Modal open={open} onClose={onClose} title="Request leave">
      <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); setErrors({}); submit.mutate(); }}>
        <Field label="Leave type" htmlFor="rl-type" error={err.leave_type}>
          <Select id="rl-type" value={type} onChange={setType} required
            options={(bal?.balances ?? []).map((b) => ({
              value: String(b.leave_type), label: b.name,
              hint: b.remaining == null ? "No limit · unpaid" : `${b.remaining} of ${b.entitled} days left${b.carried_forward ? ` (incl. ${b.carried_forward} carried)` : ""}`,
              icon: <span className="h-3 w-3 rounded-full" style={{ background: b.color }} />,
            }))} />
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="From" htmlFor="rl-start" error={err.start_date}>
            <DatePicker id="rl-start" value={start} onChange={setStart} clearable={false} required />
          </Field>
          <Field label="To" htmlFor="rl-end" error={err.end_date}>
            <DatePicker id="rl-end" value={end} onChange={setEnd} clearable={false} required min={start} />
          </Field>
        </div>

        {halfAllowed && (
          <div className="flex flex-wrap items-center gap-4">
            <Checkbox checked={half} onChange={setHalf} label="Half day" description="Counts as 0.5 days." />
            {half && (
              <div role="radiogroup" aria-label="Which half" className="flex rounded-lg bg-slate-100 p-0.5">
                {(["first", "second"] as const).map((p) => (
                  <button type="button" key={p} role="radio" aria-checked={part === p} onClick={() => setPart(p)}
                    className={`rounded-md px-3 py-1 text-xs font-semibold transition ${part === p ? "bg-surface text-brand-700 shadow-sm" : "text-slate-500"}`}>
                    {p === "first" ? "First half (morning)" : "Second half (afternoon)"}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {single && chosen && !chosen.allow_half_day && <p className="text-xs text-slate-500">{chosen.name} is taken in full days.</p>}
        {(err.half_day || err.half_day_part) && <p className="text-xs text-red-600">{err.half_day || err.half_day_part}</p>}

        <div className={`flex items-center justify-between rounded-xl px-4 py-3 text-sm ${after != null && after < 0 ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200" : "bg-brand-50 text-brand-700"}`}>
          <span>
            <b className="text-lg">{days}</b> {chosen?.counts_non_working_days ? "calendar" : "working"} day{days === 1 ? "" : "s"}
            {days === 0 && !chosen?.counts_non_working_days && " (weekend or holiday)"}
          </span>
          {after != null && <span>{after < 0 ? `${-after} more than you have` : `${after} left after this`}</span>}
        </div>

        {preview && preview.exceptions.length > 0 && !blocking && (
          <div className="rounded-xl bg-amber-50 px-4 py-3 text-sm text-amber-800 ring-1 ring-amber-200">
            <p className="flex items-center gap-1.5 font-semibold"><ShieldAlert size={15} /> Outside the leave policy: HR has to approve this</p>
            <ul className="mt-1 list-disc pl-5 text-xs">{preview.exceptions.map((x) => <li key={x.code}>{x.message}</li>)}</ul>
            <p className="mt-1 text-xs">You can still send it. Explain why in the reason.</p>
          </div>
        )}

        <Field label={`Reason${chosen?.reason_required || preview?.exceptions.length ? "" : " (optional)"}`} htmlFor="rl-reason" error={err.reason}>
          <textarea id="rl-reason" className="input" rows={3} value={reason} onChange={(e) => setReason(e.target.value)}
            required={!!chosen?.reason_required} placeholder="Only your approvers and HR can see this." />
        </Field>

        {(docNeeded || files.length > 0 || chosen?.document_required_over != null) && (
          <div>
            <p className="label flex items-center gap-1.5"><Paperclip size={14} /> Supporting documents {docNeeded ? <span className="text-red-600">· required</span> : <span className="font-normal text-slate-400">· optional</span>}</p>
            <FileDrop files={files} onChange={setFiles} hint="Medical certificate, invitation, ticket… PDF or image. Only you, your approvers and HR can open it." />
            {(errors.documents || docMissing) && (
              <p className="mt-1 flex items-center gap-1 text-xs text-red-600"><AlertTriangle size={12} /> {errors.documents || `${chosen?.name ?? "This leave"} needs a supporting document${chosen?.document_required_over ? ` when longer than ${chosen.document_required_over} day(s)` : ""}.`}</p>
            )}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 border-t border-slate-100 pt-4">
          {preview?.routed_to && !blocking && <span className="mr-auto text-xs text-slate-500">Goes to <b className="text-slate-700">{preview.routed_to}</b></span>}
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={submit.isPending || !type || days === 0 || blocking}>{submit.isPending ? "Sending…" : "Send request"}</button>
        </div>
      </form>
    </Modal>
  );
}
