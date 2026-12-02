import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, CalendarClock } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { useAuth } from "../auth";
import DatePicker from "../components/DatePicker";
import { empStatusOptions } from "../components/employee";
import { departmentOptions } from "../components/options";
import { RoleBadge, ROLE_HINTS } from "../components/RoleBadge";
import Select from "../components/Select";
import { Avatar } from "../components/ui";
import { Department, Employee, EMPLOYMENT_TYPES, Page, ROLES } from "../types";
import { formatDate } from "../util";

/** HR / admin form for registering and editing employees. Resigning and offboarding live on the profile page. */

const today = () => new Date().toISOString().slice(0, 10);

const blank = {
  first_name: "", last_name: "", email: "", phone: "", role: "developer", department: "", designation: "", manager: "",
  employment_type: "full_time", join_date: today(), status: "active", exit_date: "",
  skills: "", experience_years: "0",
  emergency_contact_name: "", emergency_contact_relation: "", emergency_contact_phone: "",
};
type Form = typeof blank;

// A change to any of these is a job change: it goes into the history with an effective date.
const JOB_FIELDS: (keyof Form)[] = ["department", "designation", "manager", "role", "employment_type"];

export default function EmployeeForm() {
  const { id = "new" } = useParams(); // the /employees/new route has no :id
  const isNew = id === "new";
  const { user } = useAuth();
  const perms = user?.permissions;
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>(blank);
  const [loaded, setLoaded] = useState<Form | null>(null);
  const [effective, setEffective] = useState(today());
  const [photo, setPhoto] = useState<File | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});

  const { data: employee } = useQuery({ queryKey: ["employee", id], queryFn: () => api<Employee>(`/api/employees/${id}/`), enabled: !isNew });
  const { data: departments } = useQuery({ queryKey: ["departments"], queryFn: () => api<Department[]>("/api/departments/") });
  const { data: managers } = useQuery({
    queryKey: ["employees", "managers"],
    queryFn: () => api<Page<Employee>>("/api/employees/?status=current&ordering=user__first_name&page_size=500"),
  });

  useEffect(() => {
    if (!employee) return;
    const next = { ...blank };
    (Object.keys(blank) as (keyof Form)[]).forEach((k) => {
      const v = employee[k as keyof Employee];
      next[k] = v == null ? "" : String(v);
    });
    setForm(next);
    setLoaded(next);
  }, [employee]);

  const canEdit = isNew ? !!perms?.manage_employees : !!employee?.can.edit;
  const isSelf = !isNew && employee?.user_id === user?.id;
  const roleLocked = !canEdit || (isSelf && !perms?.grant_super_admin);
  const roleChoices = ROLES.filter((r) => r.value !== "super_admin" || perms?.grant_super_admin || form.role === "super_admin");
  const jobChanged = useMemo(() => !!loaded && JOB_FIELDS.some((k) => form[k] !== loaded[k]), [form, loaded]);
  const backTo = isNew ? "/employees" : `/employees/${id}`;

  const save = useMutation({
    mutationFn: () => {
      const body = new FormData();
      Object.entries(form).forEach(([k, v]) => {
        if (k === "exit_date" && form.status !== "notice") return; // set by Record resignation
        if (k === "status" && isNew) return;
        body.append(k, v);
      });
      if (jobChanged) body.append("effective_date", effective);
      if (photo) body.append("photo", photo);
      return api<Employee>(isNew ? "/api/employees/" : `/api/employees/${id}/`, { method: isNew ? "POST" : "PATCH", body });
    },
    onSuccess: (saved) => {
      qc.invalidateQueries({ queryKey: ["employees"] });
      qc.invalidateQueries({ queryKey: ["employee"] });
      toast.success(isNew ? `${saved.full_name} registered as ${saved.emp_code}. Invite email sent.` : "Saved.");
      navigate(`/employees/${saved.id}`);
    },
    onError: (err) => {
      if (err instanceof ApiError) setErrors(Object.fromEntries(Object.keys(err.data).map((k) => [k, err.field(k) ?? ""])));
      toast.error((err as Error).message);
    },
  });

  const pick = (k: keyof Form) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const input = (k: keyof Form, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}, hint?: string) => (
    <FieldBox id={k} label={label} error={errors[k]} hint={hint}>
      <input id={k} className="input" value={form[k]} onChange={(e) => pick(k)(e.target.value)} disabled={!canEdit} {...props} />
    </FieldBox>
  );

  if (!isNew && employee && !canEdit) {
    return (
      <div className="card mx-auto max-w-lg p-10 text-center">
        <p className="font-semibold">You can't edit this record.</p>
        <p className="mt-1 text-sm text-slate-500">
          {employee.role === "super_admin" ? "Only a super admin can change a super admin's record." : "Ask HR to make the change."}
        </p>
        <Link to={backTo} className="btn-secondary mt-4">Back to profile</Link>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl">
      <Link to={backTo} className="inline-flex items-center gap-1 text-sm font-medium text-slate-500 hover:text-slate-800">
        <ArrowLeft size={16} /> {isNew ? "Employees" : "Profile"}
      </Link>
      <div className="mb-4 mt-2 flex items-center gap-4">
        {!isNew && <Avatar name={employee?.full_name} photo={employee?.photo} size={56} />}
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{isNew ? "Register employee" : `Edit ${employee?.full_name ?? "…"}`}</h1>
          <p className="text-sm text-slate-500">
            {isNew ? "They'll get an email to set their password. The employee ID is assigned automatically."
              : employee && <>Employee ID <span className="font-mono">{employee.emp_code}</span></>}
          </p>
        </div>
      </div>

      <form onSubmit={(e: FormEvent) => { e.preventDefault(); setErrors({}); save.mutate(); }} className="card divide-y divide-slate-100">
        <Section title="Personal details">
          {input("first_name", "First name", { required: true })}
          {input("last_name", "Last name", { required: true })}
          {input("email", "Official email", { type: "email", required: true })}
          {input("phone", "Mobile number", { type: "tel" })}
          <div className="sm:col-span-2">
            <label className="label" htmlFor="photo">Profile photo</label>
            <input id="photo" type="file" accept="image/*" disabled={!canEdit} onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} className="text-sm" />
          </div>
        </Section>

        <Section title="Job">
          {input("designation", "Designation", { required: true, placeholder: "Software Engineer" })}
          <FieldBox id="department" label="Department" error={errors.department}>
            <Select id="department" value={form.department} onChange={pick("department")} required disabled={!canEdit}
              options={departmentOptions(departments)} placeholder="Choose a department" />
          </FieldBox>
          <FieldBox id="manager" label="Reporting manager" error={errors.manager}>
            <Select id="manager" value={form.manager} onChange={pick("manager")} disabled={!canEdit} searchable
              options={[{ value: "", label: "No manager", icon: <Avatar size={22} /> },
                ...(managers?.results.filter((m) => String(m.id) !== id).map((m) => ({
                  value: String(m.id), label: m.full_name, hint: m.designation, icon: <Avatar name={m.full_name} photo={m.photo} size={22} />,
                })) ?? [])]} />
          </FieldBox>
          <FieldBox id="employment_type" label="Employment type" error={errors.employment_type}>
            <Select id="employment_type" value={form.employment_type} onChange={pick("employment_type")} disabled={!canEdit}
              options={EMPLOYMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))} />
          </FieldBox>
          <FieldBox id="role" label="Access role" error={errors.role}
            hint={canEdit && isSelf && roleLocked ? "You can't change your own role." : undefined}>
            <Select id="role" value={form.role} onChange={pick("role")} disabled={roleLocked}
              options={roleChoices.map((r) => ({ value: r.value, label: r.label, hint: ROLE_HINTS[r.value], icon: <RoleBadge role={r.value} dot /> }))} />
          </FieldBox>
          <FieldBox id="join_date" label="Joining date" error={errors.join_date}>
            <DatePicker id="join_date" value={form.join_date} onChange={pick("join_date")} disabled={!canEdit} required clearable={false} />
          </FieldBox>
          {!isNew && (form.status === "active" || form.status === "on_leave") && (
            <FieldBox id="status" label="Status" error={errors.status} hint="Resignations and exits are recorded from the profile.">
              <Select id="status" value={form.status} onChange={pick("status")} disabled={!canEdit}
                options={empStatusOptions().filter((o) => o.value === "active" || o.value === "on_leave")} />
            </FieldBox>
          )}
          {form.status === "notice" && (
            <FieldBox id="exit_date" label="Last working day" error={errors.exit_date}
              hint={employee?.resignation_date ? `Resigned on ${formatDate(employee.resignation_date)}.` : undefined}>
              <DatePicker id="exit_date" value={form.exit_date} onChange={pick("exit_date")} disabled={!canEdit} clearable={false} />
            </FieldBox>
          )}
        </Section>

        {jobChanged && (
          <div className="flex flex-wrap items-center gap-3 bg-amber-50/60 px-6 py-4 text-sm md:px-8">
            <CalendarClock size={18} className="text-amber-600" />
            <span className="font-medium text-slate-700">These job changes take effect on</span>
            <div className="w-44"><DatePicker aria-label="Effective date" value={effective} onChange={(v) => setEffective(v || today())} clearable={false} /></div>
            <span className="text-xs text-slate-500">Saved to their employment history.</span>
          </div>
        )}

        <Section title="Skills and experience">
          <div className="sm:col-span-2">{input("skills", "Skills", { placeholder: "React, Django, Manual testing" }, "Separate with commas.")}</div>
          {input("experience_years", "Experience before joining (years)", { type: "number", min: 0, max: 60, step: 0.5 })}
        </Section>

        <Section title="Emergency contact" note="Only HR, admins and the employee can see this.">
          {input("emergency_contact_name", "Name")}
          {input("emergency_contact_relation", "Relationship", { placeholder: "Spouse, parent…" })}
          {input("emergency_contact_phone", "Phone", { type: "tel" })}
        </Section>

        <div className="flex items-center justify-end gap-2 px-6 py-4 md:px-8">
          <Link to={backTo} className="btn-secondary">Cancel</Link>
          <button className="btn-primary" disabled={save.isPending || !canEdit}>
            {save.isPending ? "Saving…" : isNew ? "Register and send invite" : "Save changes"}
          </button>
        </div>
      </form>
    </div>
  );
}

function Section({ title, note, children }: { title: string; note?: string; children: ReactNode }) {
  return (
    <section className="p-6 md:p-8">
      <h2 className="text-sm font-bold uppercase tracking-wider text-slate-500">{title}</h2>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
      <div className="mt-4 grid gap-4 sm:grid-cols-2">{children}</div>
    </section>
  );
}

export function FieldBox({ id, label, error, hint, children }: { id: string; label: string; error?: string; hint?: string; children: ReactNode }) {
  return (
    <div>
      <label className="label" htmlFor={id}>{label}</label>
      {children}
      {error ? <p className="mt-1 text-xs text-red-600">{error}</p> : hint && <p className="mt-1 text-xs text-slate-500">{hint}</p>}
    </div>
  );
}
