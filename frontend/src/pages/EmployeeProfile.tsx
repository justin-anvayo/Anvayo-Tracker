import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle, ArrowLeft, Briefcase, CalendarDays, CheckCircle2, Clock, Mail, Pencil, Phone, Send, ShieldAlert,
  Sparkles, UserMinus, Users,
} from "lucide-react";
import { FormEvent, ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import { Panel } from "../components/cards";
import { Checkbox } from "../components/controls";
import DatePicker from "../components/DatePicker";
import { AccountChip, EmpStatusChip, years } from "../components/employee";
import { RoleBadge } from "../components/RoleBadge";
import Select from "../components/Select";
import { Avatar, EmptyState, Modal, Skeleton } from "../components/ui";
import { useConfirm } from "../confirm";
import { Employee, EmployeeHistoryEntry, HistoryKind, OffboardingImpact, Page } from "../types";
import { formatDate } from "../util";
import { FieldBox } from "./EmployeeForm";

const today = () => new Date().toISOString().slice(0, 10);

/** One employee's record: details, team, projects, history and the HR lifecycle actions. */
export default function EmployeeProfile() {
  const { id } = useParams();
  const { user } = useAuth();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [modal, setModal] = useState<"resign" | "offboard" | "self" | null>(null);

  const { data: e, isLoading, error } = useQuery({ queryKey: ["employee", id], queryFn: () => api<Employee>(`/api/employees/${id}/`) });
  const { data: history } = useQuery({
    queryKey: ["employee", id, "history"],
    queryFn: () => api<EmployeeHistoryEntry[]>(`/api/employees/${id}/history/`),
    enabled: !!e?.can.view_history,
  });
  const { data: reports } = useQuery({
    queryKey: ["employees", "reports-of", id],
    queryFn: () => api<Page<Employee>>(`/api/employees/?manager=${id}&status=current&ordering=user__first_name&page_size=100`),
    enabled: !!e && e.reports_count > 0,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["employee"] });
    qc.invalidateQueries({ queryKey: ["employees"] });
  };
  const withdraw = useMutation({
    mutationFn: () => api(`/api/employees/${id}/withdraw-resignation/`, { method: "POST" }),
    onSuccess: () => { refresh(); toast.success("Resignation withdrawn."); },
    onError: (err) => toast.error((err as Error).message),
  });
  const resend = useMutation({
    mutationFn: () => api(`/api/employees/${id}/resend-invite/`, { method: "POST" }),
    onSuccess: () => toast.success("Invite sent again."),
    onError: (err) => toast.error((err as Error).message),
  });

  if (isLoading) return <div className="mx-auto max-w-5xl space-y-4"><Skeleton className="h-40" /><Skeleton className="h-72" /></div>;
  if (error || !e) {
    return <div className="card mx-auto max-w-lg"><EmptyState icon={<Users size={26} />} title="Employee not found" text="They may have left, or you don't have access." action={<Link to="/employees" className="btn-secondary">Back to employees</Link>} /></div>;
  }

  const isSelf = e.user_id === user?.id;
  const current = e.status !== "resigned";
  const skills = e.skills.split(",").map((s) => s.trim()).filter(Boolean);

  return (
    <div className="mx-auto max-w-5xl">
      <Link to="/employees" className="inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800"><ArrowLeft size={16} /> Employees</Link>

      {/* Header */}
      <div className="card mt-2 p-6">
        <div className="flex flex-wrap items-start gap-5">
          <Avatar name={e.full_name} photo={e.photo} size={80} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-2xl font-bold tracking-tight">{e.full_name}</h1>
              {isSelf && <span className="chip bg-brand-50 text-brand-700">You</span>}
            </div>
            <p className="mt-0.5 text-slate-600">{e.designation} · {e.department_name}</p>
            <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
              <span className="chip bg-slate-100 font-mono text-slate-600">{e.emp_code}</span>
              <EmpStatusChip status={e.status} />
              <span className="chip bg-slate-100 text-slate-600">{e.employment_type_display}</span>
              <RoleBadge role={e.role} />
              {(e.can.edit || isSelf) && <AccountChip status={e.account_status} />}
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            {e.can.edit_own_profile && <button className="btn-secondary" onClick={() => setModal("self")}><Pencil size={16} /> Edit my profile</button>}
            {e.can.edit && <Link to={`/employees/${e.id}/edit`} className="btn-secondary"><Pencil size={16} /> Edit record</Link>}
            {e.can.lifecycle && e.account_status === "invited" && current && (
              <button className="btn-secondary" disabled={resend.isPending} onClick={async () => {
                if (await confirm({ title: "Resend the invite email?", message: <>A new set-password link goes to <b>{e.email}</b>. Older links stop working.</>, confirmText: "Send invite" })) resend.mutate();
              }}><Send size={16} /> Resend invite</button>
            )}
            {e.can.lifecycle && (e.status === "active" || e.status === "on_leave") && (
              <button className="btn-secondary" onClick={() => setModal("resign")}><UserMinus size={16} /> Record resignation</button>
            )}
            {e.can.lifecycle && current && (
              <button className="btn-secondary text-red-600" onClick={() => setModal("offboard")}><ShieldAlert size={16} /> Offboard</button>
            )}
          </div>
        </div>

        {e.status === "notice" && (
          <Banner tone="amber" icon={<Clock size={18} />}>
            Serving notice. Resigned {e.resignation_date && formatDate(e.resignation_date)}, last working day <b>{e.exit_date && formatDate(e.exit_date)}</b>.
            {e.exit_reason && <> Reason: {e.exit_reason}.</>}
            {e.can.lifecycle && (
              <button className="ml-auto font-semibold text-amber-800 underline-offset-2 hover:underline" disabled={withdraw.isPending}
                onClick={async () => { if (await confirm({ title: `Withdraw ${e.first_name}'s resignation?`, message: "They go back to Active and the exit date is cleared.", confirmText: "Withdraw" })) withdraw.mutate(); }}>
                Withdraw resignation
              </button>
            )}
          </Banner>
        )}
        {e.status === "resigned" && (
          <Banner tone="slate" icon={<UserMinus size={18} />}>
            Left the company on <b>{e.exit_date ? formatDate(e.exit_date) : "—"}</b>. Their login is disabled; the record is kept.
            {e.exit_reason && <> Reason: {e.exit_reason}.</>}
          </Banner>
        )}
        {e.profile_completion && e.profile_completion.percent < 100 && current && (
          <Banner tone="brand" icon={<Sparkles size={18} />}>
            <div className="flex-1">
              Profile {e.profile_completion.percent}% complete. Missing: {e.profile_completion.missing.join(", ")}.
              <div className="mt-2 h-1.5 w-full max-w-xs rounded-full bg-brand-100"><div className="h-full rounded-full bg-brand-500" style={{ width: `${e.profile_completion.percent}%` }} /></div>
            </div>
            {isSelf && <button className="btn-primary" onClick={() => setModal("self")}>Complete profile</button>}
          </Banner>
        )}
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-3">
        <div className="space-y-4 lg:col-span-2">
          <Panel title="Contact">
            <dl className="grid gap-4 sm:grid-cols-2">
              <Item icon={<Mail size={16} />} label="Official email"><a href={`mailto:${e.email}`} className="text-brand-700 hover:underline">{e.email}</a></Item>
              <Item icon={<Phone size={16} />} label="Mobile">{e.phone || <Muted>{isSelf || e.can.edit ? "Not added" : "Hidden"}</Muted>}</Item>
            </dl>
          </Panel>

          <Panel title="Job">
            <dl className="grid gap-4 sm:grid-cols-2">
              <Item icon={<Briefcase size={16} />} label="Designation">{e.designation}</Item>
              <Item icon={<Users size={16} />} label="Department"><Link to={`/employees?department=${e.department}`} className="hover:underline">{e.department_name}</Link></Item>
              <Item icon={<Users size={16} />} label="Reporting manager">
                {e.manager ? <Link to={`/employees/${e.manager}`} className="text-brand-700 hover:underline">{e.manager_name}</Link> : <Muted>No manager</Muted>}
              </Item>
              <Item icon={<CalendarDays size={16} />} label="Joined">{formatDate(e.join_date)} <Muted>· {years(e.tenure_years)}</Muted></Item>
            </dl>
          </Panel>

          <Panel title="Skills and experience">
            {skills.length ? (
              <div className="flex flex-wrap gap-1.5">{skills.map((s) => <span key={s} className="chip bg-slate-100 text-slate-700">{s}</span>)}</div>
            ) : <Muted>No skills added yet.</Muted>}
            <p className="mt-4 text-sm text-slate-600">
              <b className="text-slate-900">{e.total_experience_years} years</b> total experience
              <Muted> ({Number(e.experience_years)} before joining + {e.tenure_years} here)</Muted>
            </p>
          </Panel>

          {e.can.view_emergency_contact && (
            <Panel title="Emergency contact" action={<span className="text-xs text-slate-500">Visible to HR, admins and {isSelf ? "you" : e.first_name}</span>}>
              {e.emergency_contact_name ? (
                <dl className="grid gap-4 sm:grid-cols-3">
                  <Item label="Name">{e.emergency_contact_name}</Item>
                  <Item label="Relationship">{e.emergency_contact_relation || <Muted>—</Muted>}</Item>
                  <Item label="Phone">{e.emergency_contact_phone || <Muted>—</Muted>}</Item>
                </dl>
              ) : <Muted>Not added yet.</Muted>}
            </Panel>
          )}

          {e.can.view_history && (
            <Panel title="Employment history">
              {!history ? <Skeleton className="h-24" /> : history.length === 0 ? <Muted>No changes recorded.</Muted> : <Timeline entries={history} />}
            </Panel>
          )}
        </div>

        <div className="space-y-4">
          <Panel title="Projects">
            {e.projects.length === 0 ? <Muted>Not on any project.</Muted> : (
              <ul className="space-y-1">
                {e.projects.map((p) => (
                  <li key={p.id}>
                    <Link to={`/projects/${p.id}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50">
                      <span className="h-2.5 w-2.5 rounded-full" style={{ background: p.color }} />
                      <span className="font-mono text-xs text-slate-500">{p.key}</span>
                      <span className="truncate font-medium">{p.name}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>

          <Panel title={`Direct reports${e.reports_count ? ` · ${e.reports_count}` : ""}`}>
            {e.reports_count === 0 ? <Muted>Nobody reports to {isSelf ? "you" : e.first_name}.</Muted> : (
              <ul className="space-y-1">
                {(reports?.results ?? []).map((r) => (
                  <li key={r.id}>
                    <Link to={`/employees/${r.id}`} className="flex items-center gap-2.5 rounded-lg px-2 py-1.5 hover:bg-slate-50">
                      <Avatar name={r.full_name} photo={r.photo} size={28} />
                      <div className="min-w-0">
                        <p className="truncate text-sm font-medium">{r.full_name}</p>
                        <p className="truncate text-xs text-slate-500">{r.designation}</p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>

      {modal === "resign" && <ResignModal employee={e} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === "offboard" && <OffboardModal employee={e} onClose={() => setModal(null)} onDone={refresh} />}
      {modal === "self" && <OwnProfileModal employee={e} onClose={() => setModal(null)} onDone={refresh} />}
    </div>
  );
}

/* ---------------------------------------------------------------- pieces */

const Muted = ({ children }: { children: ReactNode }) => <span className="text-sm text-slate-400">{children}</span>;

function Item({ icon, label, children }: { icon?: ReactNode; label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-slate-500">{icon}{label}</dt>
      <dd className="mt-1 text-sm text-slate-900">{children}</dd>
    </div>
  );
}

const BANNER = {
  amber: "bg-amber-50 text-amber-800 ring-amber-200",
  slate: "bg-slate-50 text-slate-700 ring-slate-200",
  brand: "bg-brand-50/60 text-slate-700 ring-brand-100",
};

function Banner({ tone, icon, children }: { tone: keyof typeof BANNER; icon: ReactNode; children: ReactNode }) {
  return <div className={`mt-5 flex flex-wrap items-center gap-3 rounded-xl px-4 py-3 text-sm ring-1 ${BANNER[tone]}`}>{icon}{children}</div>;
}

const KIND_DOT: Partial<Record<HistoryKind, string>> = {
  joined: "bg-emerald-500", activated: "bg-emerald-400", resignation: "bg-amber-500", resignation_withdrawn: "bg-sky-500", exit: "bg-slate-500",
};

function Timeline({ entries }: { entries: EmployeeHistoryEntry[] }) {
  return (
    <ol className="relative ml-1.5 border-l border-slate-200">
      {entries.map((h) => (
        <li key={h.id} className="relative pb-5 pl-5 last:pb-0">
          <span className={`absolute -left-[5px] top-1.5 h-2.5 w-2.5 rounded-full ring-4 ring-surface ${KIND_DOT[h.kind] ?? "bg-brand-500"}`} />
          <div className="flex flex-wrap items-baseline justify-between gap-x-3">
            <p className="text-sm font-semibold text-slate-900">{h.kind_display}</p>
            <time className="text-xs text-slate-500">{formatDate(h.effective_date)}</time>
          </div>
          <p className="text-sm text-slate-600">
            {h.old_value && <><span className="text-slate-400 line-through decoration-slate-300">{h.old_value}</span> → </>}
            {h.new_value}
          </p>
          {(h.note || h.changed_by_name) && (
            <p className="mt-0.5 text-xs text-slate-500">{[h.note, h.changed_by_name && `by ${h.changed_by_name}`].filter(Boolean).join(" · ")}</p>
          )}
        </li>
      ))}
    </ol>
  );
}

function useFieldErrors() {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const fail = (err: unknown) => {
    if (err instanceof ApiError) setErrors(Object.fromEntries(Object.keys(err.data).map((k) => [k, err.field(k) ?? ""])));
    toast.error((err as Error).message);
  };
  return { errors, setErrors, fail };
}

/* ---------------------------------------------------------------- modals */

function ResignModal({ employee: e, onClose, onDone }: { employee: Employee; onClose: () => void; onDone: () => void }) {
  const [resignedOn, setResignedOn] = useState(today());
  const [lastDay, setLastDay] = useState("");
  const [reason, setReason] = useState("");
  const { errors, setErrors, fail } = useFieldErrors();
  const save = useMutation({
    mutationFn: () => api(`/api/employees/${e.id}/resign/`, { method: "POST", json: { resignation_date: resignedOn, exit_date: lastDay, reason } }),
    onSuccess: () => { onDone(); toast.success(`Resignation recorded.${e.manager_name ? ` ${e.manager_name} has been told.` : ""}`); onClose(); },
    onError: fail,
  });
  return (
    <Modal open onClose={onClose} title={`Record ${e.first_name}'s resignation`}>
      <form className="space-y-4" onSubmit={(ev: FormEvent) => { ev.preventDefault(); setErrors({}); save.mutate(); }}>
        <p className="text-sm text-slate-600">They move to <b>Serving notice</b> and keep working and logging in until you offboard them.</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <FieldBox id="resignation_date" label="Resigned on" error={errors.resignation_date}>
            <DatePicker id="resignation_date" value={resignedOn} onChange={(v) => setResignedOn(v || today())} clearable={false} />
          </FieldBox>
          <FieldBox id="exit_date" label="Last working day" error={errors.exit_date}>
            <DatePicker id="exit_date" value={lastDay} onChange={setLastDay} min={resignedOn} required placeholder="Pick a date" />
          </FieldBox>
        </div>
        <FieldBox id="reason" label="Reason (optional)" error={errors.reason} hint="Only HR and admins see this.">
          <input id="reason" className="input" value={reason} onChange={(ev) => setReason(ev.target.value)} placeholder="Higher studies, relocation…" maxLength={255} />
        </FieldBox>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending || !lastDay}>{save.isPending ? "Saving…" : "Record resignation"}</button>
        </div>
      </form>
    </Modal>
  );
}

function OffboardModal({ employee: e, onClose, onDone }: { employee: Employee; onClose: () => void; onDone: () => void }) {
  const navigate = useNavigate();
  const { data: impact } = useQuery({ queryKey: ["employee", e.id, "offboard"], queryFn: () => api<OffboardingImpact>(`/api/employees/${e.id}/offboard/`) });
  const { data: people } = useQuery({
    queryKey: ["employees", "managers"],
    queryFn: () => api<Page<Employee>>("/api/employees/?status=current&ordering=user__first_name&page_size=500"),
  });
  const [exitDate, setExitDate] = useState(e.exit_date ?? today());
  const [successor, setSuccessor] = useState<string | null>(null);
  const [unassign, setUnassign] = useState(true);
  const [reason, setReason] = useState(e.exit_reason ?? "");
  const { errors, setErrors, fail } = useFieldErrors();

  useEffect(() => { if (impact && successor === null) setSuccessor(impact.suggested_manager ? String(impact.suggested_manager) : ""); }, [impact, successor]);

  const save = useMutation({
    mutationFn: () => api<{ reports_moved: number; issues_unassigned: number; leave_cancelled: number }>(`/api/employees/${e.id}/offboard/`, {
      method: "POST",
      json: { exit_date: exitDate, unassign_issues: unassign, reason, ...(impact?.direct_reports.length ? { new_manager: successor ? Number(successor) : null } : {}) },
    }),
    onSuccess: (r) => {
      onDone();
      const bits = [r.reports_moved && `${r.reports_moved} report${r.reports_moved === 1 ? "" : "s"} moved`,
        r.issues_unassigned && `${r.issues_unassigned} issue${r.issues_unassigned === 1 ? "" : "s"} unassigned`,
        r.leave_cancelled && `${r.leave_cancelled} leave request${r.leave_cancelled === 1 ? "" : "s"} cancelled`].filter(Boolean);
      toast.success(`${e.full_name} offboarded.${bits.length ? ` ${bits.join(", ")}.` : ""}`);
      onClose();
      navigate(`/employees/${e.id}`);
    },
    onError: fail,
  });

  const choices = (people?.results ?? []).filter((p) => p.id !== e.id && !impact?.direct_reports.some((r) => r.id === p.id));

  return (
    <Modal open onClose={onClose} title={`Offboard ${e.full_name}`} width="max-w-xl">
      <form className="space-y-5" onSubmit={(ev: FormEvent) => { ev.preventDefault(); setErrors({}); save.mutate(); }}>
        <div className="flex gap-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-800 ring-1 ring-red-200">
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <p>Their login is disabled and they're marked as <b>Left</b>. Nothing is deleted: their record, history, time and issues stay.</p>
        </div>

        <div>
          <p className="mb-2 text-sm font-semibold text-slate-900">What this affects</p>
          {!impact ? <Skeleton className="h-16" /> : (
            <ul className="space-y-1.5 text-sm text-slate-600">
              <ImpactRow n={impact.direct_reports.length} label="direct report" detail={impact.direct_reports.map((r) => r.name).join(", ")} />
              <ImpactRow n={impact.open_issues} label="open issue" detail="assigned to them" />
              <ImpactRow n={impact.led_projects.length} label="project" detail={impact.led_projects.length ? `they lead: ${impact.led_projects.map((p) => p.key).join(", ")}. Pick a new lead in project settings.` : ""} />
              <ImpactRow n={impact.pending_leave} label="pending leave request" detail="will be cancelled" />
            </ul>
          )}
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <FieldBox id="off_exit" label="Exit date" error={errors.exit_date}>
            <DatePicker id="off_exit" value={exitDate} onChange={(v) => setExitDate(v || today())} min={e.join_date} clearable={false} />
          </FieldBox>
          {!!impact?.direct_reports.length && (
            <FieldBox id="successor" label="Move their reports to" error={errors.new_manager}>
              <Select id="successor" value={successor ?? ""} onChange={setSuccessor} searchable
                options={[{ value: "", label: "No manager", icon: <Avatar size={22} /> },
                  ...choices.map((p) => ({ value: String(p.id), label: p.full_name, hint: p.designation, icon: <Avatar name={p.full_name} photo={p.photo} size={22} /> }))]} />
            </FieldBox>
          )}
        </div>
        {!!impact?.open_issues && (
          <Checkbox checked={unassign} onChange={setUnassign} label="Unassign their open issues"
            description="They go back to unassigned so the team can pick them up. Otherwise they stay assigned to a disabled account." />
        )}
        <FieldBox id="off_reason" label="Reason (optional)" error={errors.reason} hint="Only HR and admins see this.">
          <input id="off_reason" className="input" value={reason} onChange={(ev) => setReason(ev.target.value)} maxLength={255} />
        </FieldBox>

        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary bg-none bg-red-600 hover:bg-red-700" disabled={save.isPending || !impact}>{save.isPending ? "Offboarding…" : "Offboard"}</button>
        </div>
      </form>
    </Modal>
  );
}

function ImpactRow({ n, label, detail }: { n: number; label: string; detail?: string }) {
  return (
    <li className="flex gap-2">
      {n ? <span className="mt-0.5 h-4 w-4 shrink-0 rounded-full bg-amber-100 text-center text-[10px] font-bold leading-4 text-amber-700">{n}</span>
        : <CheckCircle2 size={16} className="mt-0.5 shrink-0 text-emerald-500" />}
      <span>{n ? <><b className="text-slate-900">{n} {label}{n === 1 ? "" : "s"}</b>{detail && <> · {detail}</>}</> : `No ${label}s`}</span>
    </li>
  );
}

function OwnProfileModal({ employee: e, onClose, onDone }: { employee: Employee; onClose: () => void; onDone: () => void }) {
  const [form, setForm] = useState({
    phone: e.phone, skills: e.skills, experience_years: String(Number(e.experience_years)),
    emergency_contact_name: e.emergency_contact_name ?? "", emergency_contact_relation: e.emergency_contact_relation ?? "",
    emergency_contact_phone: e.emergency_contact_phone ?? "",
  });
  const [photo, setPhoto] = useState<File | null>(null);
  const { errors, setErrors, fail } = useFieldErrors();
  const save = useMutation({
    mutationFn: () => {
      const body = new FormData();
      Object.entries(form).forEach(([k, v]) => body.append(k, v));
      if (photo) body.append("photo", photo);
      return api("/api/employees/me/", { method: "PATCH", body });
    },
    onSuccess: () => { onDone(); toast.success("Profile updated."); onClose(); },
    onError: fail,
  });
  const input = (k: keyof typeof form, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <FieldBox id={`me_${k}`} label={label} error={errors[k]} hint={hint}>
      <input id={`me_${k}`} className="input" value={form[k]} onChange={(ev) => setForm((f) => ({ ...f, [k]: ev.target.value }))} {...props} />
    </FieldBox>
  );
  return (
    <Modal open onClose={onClose} title="Edit my profile" width="max-w-xl">
      <form className="space-y-4" onSubmit={(ev: FormEvent) => { ev.preventDefault(); setErrors({}); save.mutate(); }}>
        <div className="flex items-center gap-4">
          <Avatar name={e.full_name} photo={photo ? URL.createObjectURL(photo) : e.photo} size={56} />
          <div>
            <label className="label" htmlFor="me_photo">Profile photo</label>
            <input id="me_photo" type="file" accept="image/*" className="text-sm" onChange={(ev) => setPhoto(ev.target.files?.[0] ?? null)} />
            {errors.photo && <p className="mt-1 text-xs text-red-600">{errors.photo}</p>}
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          {input("phone", "Mobile number", { type: "tel" })}
          {input("experience_years", "Experience before joining (years)", { type: "number", min: 0, max: 60, step: 0.5 })}
        </div>
        {input("skills", "Skills", { placeholder: "React, Django, Manual testing" }, "Separate with commas.")}
        <p className="pt-2 text-sm font-semibold text-slate-900">Emergency contact <span className="font-normal text-slate-500">· only HR and admins see this</span></p>
        <div className="grid gap-4 sm:grid-cols-3">
          {input("emergency_contact_name", "Name")}
          {input("emergency_contact_relation", "Relationship")}
          {input("emergency_contact_phone", "Phone", { type: "tel" })}
        </div>
        <p className="text-xs text-slate-500">Name, designation, department and manager are kept by HR. Ask them to change those.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn-primary" disabled={save.isPending}>{save.isPending ? "Saving…" : "Save"}</button>
        </div>
      </form>
    </Modal>
  );
}
