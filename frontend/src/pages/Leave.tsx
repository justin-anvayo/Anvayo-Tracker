import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Check, ChevronLeft, ChevronRight, Inbox, Palmtree, Paperclip, Plus, Search, SearchX, Settings2, ShieldAlert, Trash2, Users, X } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../api";
import { useConfirm } from "../confirm";
import { useAuth } from "../auth";
import { Switch } from "../components/controls";
import DatePicker from "../components/DatePicker";
import DecisionModal from "../components/DecisionModal";
import RequestLeaveModal from "../components/RequestLeaveModal";
import { Pager, useServerPages } from "../components/Pager";
import { anyOption, departmentOptions } from "../components/options";
import Select from "../components/Select";
import { Avatar, EmptyState, Field, Modal, PageHeader, Skeleton } from "../components/ui";
import { PROJECT_COLORS } from "../lib/meta";
import { addDaysISO, fromISODate, todayISO, weekStartISO } from "../lib/time";
import type { Department, Holiday, LeaveBalance, LeavePolicy, LeaveRequest, LeaveStatus, LeaveType, Page, UserMini } from "../types";
import { formatDate, timeAgo } from "../util";
import { TabDef, Tabs } from "./TimeTracking";

const STATUS: Record<LeaveStatus, { label: string; chip: string }> = {
  pending: { label: "Pending", chip: "bg-amber-50 text-amber-700 ring-1 ring-amber-200" },
  approved: { label: "Approved", chip: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200" },
  rejected: { label: "Rejected", chip: "bg-red-50 text-red-700 ring-1 ring-red-200" },
  cancelled: { label: "Cancelled", chip: "bg-slate-100 text-slate-500" },
};

const range = (r: { start_date: string; end_date: string; half_day?: boolean; half_day_part?: string }) =>
  r.start_date === r.end_date
    ? `${formatDate(r.start_date)}${r.half_day ? ` (${r.half_day_part === "first" ? "first half" : r.half_day_part === "second" ? "second half" : "half day"})` : ""}`
    : `${formatDate(r.start_date)} – ${formatDate(r.end_date)}`;

export default function Leave() {
  const { user } = useAuth();
  const perms = user?.permissions;
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "mine";
  const [requesting, setRequesting] = useState(false);

  const { data: approvals } = useQuery({
    queryKey: ["leave", "requests", "approvals"],
    queryFn: () => api<Page<LeaveRequest>>("/api/leave/requests/?scope=approvals"),
    enabled: !!perms?.approve_leave,
  });

  const tabs: TabDef[] = [{ key: "mine", label: "My leave", icon: <Palmtree size={16} /> }];
  if (perms?.approve_leave) {
    tabs.push({ key: "approvals", label: "Approvals", icon: <Inbox size={16} />, badge: approvals?.count });
    tabs.push({ key: "team", label: "Team requests", icon: <Users size={16} /> });
  }
  tabs.push({ key: "calendar", label: "Who's off", icon: <CalendarDays size={16} /> });
  if (perms?.manage_leave) tabs.push({ key: "settings", label: "Leave settings", icon: <Settings2 size={16} /> });
  const active = tabs.some((t) => t.key === tab) ? tab : "mine";

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Leave" subtitle="Balances, requests and who's away."
        actions={<button className="btn-primary" onClick={() => setRequesting(true)}><Plus size={16} /> Request leave</button>} />
      <Tabs tabs={tabs} active={active} onChange={(k) => setParams(k === "mine" ? {} : { tab: k }, { replace: true })} />

      {active === "mine" && <MyLeave onRequest={() => setRequesting(true)} />}
      {active === "approvals" && <RequestList scope="approvals" empty="No leave waiting for your approval." />}
      {active === "team" && <RequestList scope="team" empty="No leave requests from your team yet." />}
      {active === "calendar" && <WhoIsOff />}
      {active === "settings" && <LeaveSettings />}

      <RequestLeaveModal open={requesting} onClose={() => setRequesting(false)} />
    </div>
  );
}

function BalanceCard({ b }: { b: LeaveBalance }) {
  const total = b.entitled ?? b.quota;
  const pct = total ? Math.min(100, ((b.used + b.pending) / total) * 100) : 0;
  const usedPct = total ? Math.min(100, (b.used / total) * 100) : 0;
  return (
    <div className="card relative overflow-hidden p-5">
      <div className="absolute inset-x-0 top-0 h-1" style={{ background: b.color }} />
      <div className="flex items-start justify-between">
        <div>
          <p className="text-sm font-semibold text-slate-700">{b.name}</p>
          <p className="mt-1 text-3xl font-bold tracking-tight">
            {b.remaining == null ? "∞" : b.remaining}
            <span className="ml-1 text-sm font-medium text-slate-500">{b.remaining == null ? "no limit" : `of ${b.entitled ?? b.quota} left`}</span>
          </p>
        </div>
        {b.quota != null && (
          <svg viewBox="0 0 36 36" className="h-12 w-12 -rotate-90">
            <circle cx="18" cy="18" r="15" fill="none" stroke="var(--color-slate-100)" strokeWidth="4" />
            {pct > 0 && <circle cx="18" cy="18" r="15" fill="none" stroke={b.color} strokeOpacity="0.35" strokeWidth="4" strokeDasharray={`${(pct / 100) * 94.2} 94.2`} />}
            {usedPct > 0 && <circle cx="18" cy="18" r="15" fill="none" stroke={b.color} strokeWidth="4" strokeLinecap="round" strokeDasharray={`${(usedPct / 100) * 94.2} 94.2`} />}
          </svg>
        )}
      </div>
      <div className="mt-3 flex gap-3 text-xs text-slate-500">
        <span><b className="text-slate-700">{b.used}</b> used</span>
        {b.pending > 0 && <span><b className="text-amber-600">{b.pending}</b> pending</span>}
        {b.carried_forward > 0 && <span title="Unused days carried over from last year"><b className="text-slate-700">{b.carried_forward}</b> carried forward</span>}
        {!b.is_paid && <span className="chip bg-slate-100 text-slate-500">Unpaid</span>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- search and filters

const FILTER_KEYS = ["q", "status", "type", "department", "from", "to"] as const;
type FilterKey = (typeof FILTER_KEYS)[number];

/** Leave filters live in the URL (shareable, survive a reload); switching tabs clears them. */
function useLeaveFilters() {
  const [params, setParams] = useSearchParams();
  const get = (k: FilterKey) => params.get(k) ?? "";
  const set = (patch: Partial<Record<FilterKey, string>>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };
  const api = new URLSearchParams();
  if (get("q")) api.set("search", get("q"));
  if (get("status")) api.set("status", get("status"));
  if (get("type")) api.set("leave_type", get("type"));
  if (get("department")) api.set("department", get("department"));
  if (get("from")) api.set("from", get("from"));
  if (get("to")) api.set("to", get("to"));
  const active = FILTER_KEYS.filter((k) => get(k)).length;
  return { get, set, query: api.toString(), active, clear: () => set(Object.fromEntries(FILTER_KEYS.map((k) => [k, ""]))) };
}
type LeaveFilters = ReturnType<typeof useLeaveFilters>;

function LeaveFilterBar({ f, status = true, department = false, placeholder = "Search name, ID or reason" }: {
  f: LeaveFilters; status?: boolean; department?: boolean; placeholder?: string;
}) {
  const [text, setText] = useState(f.get("q"));
  const urlText = f.get("q");
  useEffect(() => setText(urlText), [urlText]);
  useEffect(() => {
    const t = setTimeout(() => text.trim() !== urlText && f.set({ q: text.trim() }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  const { data: types } = useQuery({ queryKey: ["leave", "types"], queryFn: () => api<LeaveType[]>("/api/leave/types/") });
  const { data: departments } = useQuery({ queryKey: ["departments"], queryFn: () => api<Department[]>("/api/departments/"), enabled: department });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative min-w-[14rem] flex-1">
        <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
        <input className="input h-10 pl-9" placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} aria-label="Search leave" />
      </div>
      {status && (
        <div className="w-40"><Select aria-label="Status" value={f.get("status")} onChange={(v) => f.set({ status: v })}
          options={[anyOption("Any status"), ...(Object.keys(STATUS) as LeaveStatus[]).map((k) => ({ value: k, label: STATUS[k].label }))]} /></div>
      )}
      <div className="w-44"><Select aria-label="Leave type" value={f.get("type")} onChange={(v) => f.set({ type: v })}
        options={[anyOption("Any leave type"), ...(types ?? []).map((t) => ({ value: String(t.id), label: t.name, icon: <span className="h-2.5 w-2.5 rounded-full" style={{ background: t.color }} /> }))]} /></div>
      {department && (
        <div className="w-48"><Select aria-label="Department" value={f.get("department")} onChange={(v) => f.set({ department: v })}
          options={[anyOption("All departments"), ...departmentOptions(departments)]} /></div>
      )}
      <div className="w-36"><DatePicker placeholder="From" value={f.get("from")} onChange={(v) => f.set({ from: v, to: f.get("to") && v > f.get("to") ? v : f.get("to") })} /></div>
      <div className="w-36"><DatePicker placeholder="To" value={f.get("to")} min={f.get("from") || undefined} onChange={(v) => f.set({ to: v })} /></div>
      {f.active > 0 && <button className="px-1 text-sm font-medium text-slate-500 hover:text-slate-800" onClick={f.clear}>Clear filters</button>}
    </div>
  );
}

const NoMatches = ({ onClear }: { onClear: () => void }) => (
  <EmptyState icon={<SearchX size={26} />} title="No requests match" text="Try another search, or widen the dates."
    action={<button className="btn-secondary" onClick={onClear}>Clear filters</button>} />
);

export function MyLeave({ onRequest }: { onRequest: () => void }) {
  const year = new Date().getFullYear();
  const { data: bal } = useQuery({ queryKey: ["leave", "balances", String(year)], queryFn: () => api<{ balances: LeaveBalance[] }>(`/api/leave/balances/?year=${year}`) });
  const f = useLeaveFilters();
  const paging = useServerPages(["mine", f.query]);
  const { data: mine, isLoading } = useQuery({
    queryKey: ["leave", "requests", "mine", f.query, paging.params], placeholderData: keepPreviousData,
    queryFn: () => api<Page<LeaveRequest>>(`/api/leave/requests/?scope=mine&${paging.params}&${f.query}`),
  });
  const { data: off } = useQuery({
    queryKey: ["leave", "holidays", "upcoming"],
    queryFn: () => api<{ holidays: Holiday[] }>(`/api/leave/who-is-off/?from=${todayISO()}&to=${addDaysISO(todayISO(), 120)}`),
  });

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {bal ? bal.balances.map((b) => <BalanceCard key={b.leave_type} b={b} />) : [0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-32 rounded-2xl" />)}
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <section className="card overflow-hidden lg:col-span-2">
          <div className="space-y-3 border-b border-slate-100 px-5 py-4">
            <h2 className="font-semibold">My requests</h2>
            <LeaveFilterBar f={f} placeholder="Search reason or leave type" />
          </div>
          {isLoading ? <div className="p-5"><Skeleton className="h-24" /></div>
            : mine?.results.length ? <><RequestRows rows={mine.results} mine /><Pager {...paging.pager(mine.count)} noun="requests" /></>
            : f.active ? <NoMatches onClear={f.clear} />
            : <EmptyState icon={<Palmtree size={26} />} title="No leave yet" text="Time off you request shows up here." action={<button className="btn-primary" onClick={onRequest}><Plus size={16} /> Request leave</button>} />}
        </section>
        <section className="card overflow-hidden">
          <h2 className="border-b border-slate-100 px-5 py-4 font-semibold">Upcoming holidays</h2>
          <ul className="divide-y divide-slate-100">
            {off?.holidays.length ? off.holidays.map((h) => (
              <li key={h.id} className="flex items-center gap-3 px-5 py-3">
                <span className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl bg-brand-50 text-brand-700">
                  <span className="text-[10px] font-bold uppercase leading-none">{fromISODate(h.date).toLocaleDateString(undefined, { month: "short" })}</span>
                  <span className="text-lg font-bold leading-tight">{fromISODate(h.date).getDate()}</span>
                </span>
                <span>
                  <span className="block text-sm font-semibold">{h.name}</span>
                  <span className="block text-xs text-slate-500">{fromISODate(h.date).toLocaleDateString(undefined, { weekday: "long" })}</span>
                </span>
              </li>
            )) : <li className="px-5 py-8 text-center text-sm text-slate-500">No holidays in the next 4 months.</li>}
          </ul>
        </section>
      </div>
    </div>
  );
}

function RequestRows({ rows, mine = false }: { rows: LeaveRequest[]; mine?: boolean }) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [deciding, setDeciding] = useState<{ r: LeaveRequest; mode: "approve" | "reject" } | null>(null);
  const act = useMutation({
    mutationFn: ({ r, op, note }: { r: LeaveRequest; op: string; note?: string }) =>
      api(`/api/leave/requests/${r.id}/${op}/`, { method: "POST", json: { note: note ?? "" } }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["leave"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success({ approve: "Leave approved.", reject: "Leave rejected.", cancel: "Leave cancelled." }[v.op] ?? "Done.");
      setDeciding(null);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <>
      <ul className="divide-y divide-slate-100">
        {rows.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
            {!mine && <Avatar user={r.user_detail} size={38} />}
            <div className="min-w-0 flex-1">
              <p className="flex flex-wrap items-center gap-2 text-sm">
                {!mine && <span className="font-semibold text-slate-900">{r.user_detail.full_name}</span>}
                <span className="chip text-white" style={{ background: r.leave_type_detail.color }}>{r.leave_type_detail.name}</span>
                <span className={`chip ${STATUS[r.status].chip}`}>{STATUS[r.status].label}</span>
              </p>
              <p className="mt-1 text-sm font-medium text-slate-700">{range(r)} · <b>{Number(r.days)}</b> day{Number(r.days) === 1 ? "" : "s"}</p>
              {r.reason && <p className="truncate text-xs text-slate-500">“{r.reason}”</p>}
              {r.exceptions.length > 0 && (
                <p className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="chip bg-amber-50 py-0 font-semibold text-amber-800 ring-1 ring-amber-200" title="Only HR or a Super Admin can approve it"><ShieldAlert size={11} /> Policy exception</span>
                  <span className="text-amber-700">{r.exceptions.map((x) => x.message).join(" · ")}</span>
                </p>
              )}
              {r.documents.length > 0 && (
                <p className="mt-1 flex flex-wrap gap-1.5">
                  {r.documents.map((d) => (
                    <a key={d.id} href={d.url} target="_blank" rel="noreferrer" className="chip bg-slate-100 py-0.5 text-xs text-slate-700 hover:bg-slate-200">
                      <Paperclip size={11} /> {d.name}
                    </a>
                  ))}
                </p>
              )}
              {r.status === "pending" && r.waiting_on.length > 0 && <p className="text-xs text-slate-400">Waiting on {r.waiting_on.join(", ")}</p>}
              {r.status !== "pending" && r.approver_detail && r.status !== "cancelled" && (
                <p className="text-xs text-slate-400">
                  {STATUS[r.status].label} by {r.approver_detail.full_name}{r.decided_at && ` ${timeAgo(r.decided_at)}`}{r.decision_note && ` · “${r.decision_note}”`}
                  {r.override && <span className="ml-1.5 chip bg-violet-50 py-0 text-[10px] font-semibold text-violet-700" title="Decided by HR or a Super Admin instead of the usual approver">Exceptional approval</span>}
                </p>
              )}
              {r.status === "cancelled" && r.cancelled_by_detail && (
                <p className="text-xs text-slate-400">Cancelled by {r.cancelled_by_detail.full_name}{r.cancelled_at && ` ${timeAgo(r.cancelled_at)}`}</p>
              )}
              {!mine && r.department && <p className="text-xs text-slate-400">{r.department} · requested {timeAgo(r.created_at)}</p>}
            </div>
            <div className="flex gap-2">
              {r.can_add_documents && <AddDocument r={r} />}
              {r.can_cancel && <button className="btn-secondary h-9" onClick={async () => {
                if (await confirm({
                  title: mine ? "Cancel your leave?" : `Cancel ${r.user_detail.full_name}'s leave?`, tone: "warning",
                  message: <>{r.leave_type_detail.name} · {range(r)} ({Number(r.days)} day{Number(r.days) === 1 ? "" : "s"}). The days go back to the balance.</>,
                  confirmText: "Cancel leave", cancelText: "Keep it",
                })) act.mutate({ r, op: "cancel" });
              }}>Cancel leave</button>}
              {r.can_reject && <button className="btn-secondary h-9 text-red-600" onClick={() => setDeciding({ r, mode: "reject" })}><X size={16} /> Reject</button>}
              {r.can_approve && <button className="btn-primary h-9" onClick={() => setDeciding({ r, mode: "approve" })}><Check size={16} /> Approve</button>}
              {r.can_reject && !r.can_approve && <span className="self-center text-xs text-amber-700" title="Outside the leave policy">HR approves this one</span>}
            </div>
          </li>
        ))}
      </ul>
      <DecisionModal open={!!deciding} mode={deciding?.mode ?? "approve"} busy={act.isPending}
        title={deciding?.mode === "reject" ? "Reject leave" : "Approve leave"}
        summary={deciding && <><b>{deciding.r.user_detail.full_name}</b> · {deciding.r.leave_type_detail.name} · {range(deciding.r)} ({Number(deciding.r.days)} days)
          {deciding.r.reason && <p className="mt-1 text-slate-500">“{deciding.r.reason}”</p>}</>}
        noteRequired={!!deciding?.r.needs_note}
        noteHint={deciding?.r.needs_note && (deciding.r.exceptions.length
          ? `Outside the leave policy: ${deciding.r.exceptions.map((x) => x.message).join("; ")}`
          : "This request belongs with their manager. You're deciding it as HR / Super Admin; the manager will be told.")}
        onClose={() => setDeciding(null)} onConfirm={(note) => deciding && act.mutate({ r: deciding.r, op: deciding.mode, note })} />
    </>
  );
}

function AddDocument({ r }: { r: LeaveRequest }) {
  const qc = useQueryClient();
  const upload = useMutation({
    mutationFn: (files: FileList) => {
      const body = new FormData();
      Array.from(files).forEach((f) => body.append("documents", f));
      return api(`/api/leave/requests/${r.id}/documents/`, { method: "POST", body });
    },
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["leave"] }); toast.success("Document added. Your approver has been told."); },
    onError: (e) => toast.error((e as Error).message),
  });
  return (
    <label className={`btn-secondary h-9 cursor-pointer ${upload.isPending ? "opacity-60" : ""}`} title="Add a supporting document">
      <Paperclip size={15} /> {r.documents.length ? "Add file" : "Attach"}
      <input type="file" className="hidden" multiple accept="image/*,.pdf" onChange={(e) => e.target.files?.length && upload.mutate(e.target.files)} />
    </label>
  );
}

function RequestList({ scope, empty }: { scope: "team" | "approvals"; empty: string }) {
  const f = useLeaveFilters();
  const paging = useServerPages([scope, f.query]);
  const { data, isLoading } = useQuery({
    queryKey: ["leave", "requests", scope, f.query, paging.params], placeholderData: keepPreviousData,
    queryFn: () => api<Page<LeaveRequest>>(`/api/leave/requests/?scope=${scope}&${paging.params}&${f.query}`),
  });
  return (
    <div className="space-y-4">
      <div className="card p-3">
        {/* Approvals are all pending, so no status filter there. */}
        <LeaveFilterBar f={f} status={scope === "team"} department />
      </div>
      <section className="card overflow-hidden">
        {isLoading ? <div className="p-5"><Skeleton className="h-24" /></div>
          : data?.results.length ? <><RequestRows rows={data.results} /><Pager {...paging.pager(data.count)} noun="requests" /></>
          : f.active ? <NoMatches onClear={f.clear} />
          : <EmptyState icon={<Inbox size={26} />} title="All clear" text={empty} />}
      </section>
    </div>
  );
}

function WhoIsOff() {
  const [start, setStart] = useState(weekStartISO());
  const days = Array.from({ length: 28 }, (_, i) => addDaysISO(start, i));
  const end = days[days.length - 1];
  const today = todayISO();
  const { data, isLoading } = useQuery({
    queryKey: ["leave", "who-is-off", start],
    queryFn: () => api<{ leaves: { id: number; user_detail: UserMini; leave_type_name: string; color: string; start_date: string; end_date: string; half_day: boolean }[]; holidays: Holiday[] }>(
      `/api/leave/who-is-off/?from=${start}&to=${end}`),
  });
  const { data: policy } = useQuery({ queryKey: ["leave", "policy"], queryFn: () => api<LeavePolicy>("/api/leave/policy/") });
  const weekendSet = new Set(policy?.weekend_days ?? [5, 6]);
  const isWeekend = (dt: Date) => weekendSet.has((dt.getDay() + 6) % 7); // policy uses Mon=0
  const people = new Map<number, UserMini>();
  data?.leaves.forEach((l) => people.set(l.user_detail.id, l.user_detail));
  const holidays = new Map(data?.holidays.map((h) => [h.date, h.name]));

  return (
    <section className="card overflow-hidden">
      <div className="flex flex-wrap items-center gap-3 border-b border-slate-100 px-5 py-3">
        <h2 className="font-semibold">Who's off</h2>
        <span className="text-sm text-slate-500">{formatDate(start)} – {formatDate(end)}</span>
        <div className="ml-auto flex gap-1">
          <button className="btn-ghost h-8" onClick={() => setStart(addDaysISO(start, -28))} aria-label="Previous 4 weeks"><ChevronLeft size={18} /></button>
          <button className="btn-secondary h-8 px-3" onClick={() => setStart(weekStartISO())}>Today</button>
          <button className="btn-ghost h-8" onClick={() => setStart(addDaysISO(start, 28))} aria-label="Next 4 weeks"><ChevronRight size={18} /></button>
        </div>
      </div>
      {isLoading ? <div className="p-5"><Skeleton className="h-32" /></div> : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 min-w-44 bg-surface px-4 py-2 text-left font-semibold text-slate-500">Person</th>
                {days.map((d) => {
                  const dt = fromISODate(d);
                  const weekend = isWeekend(dt);
                  return (
                    <th key={d} title={holidays.get(d)} className={`min-w-8 px-0.5 py-2 text-center font-medium ${weekend ? "text-slate-300" : "text-slate-500"}`}>
                      <div className="text-[10px] uppercase">{dt.toLocaleDateString(undefined, { weekday: "narrow" })}</div>
                      <div className={`mx-auto mt-0.5 flex h-6 w-6 items-center justify-center rounded-full ${d === today ? "bg-brand-600 font-bold text-white" : holidays.has(d) ? "bg-amber-100 font-bold text-amber-700" : ""}`}>{dt.getDate()}</div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {[...people.values()].map((p) => (
                <tr key={p.id}>
                  <td className="sticky left-0 z-10 bg-surface px-4 py-2">
                    <span className="flex items-center gap-2 whitespace-nowrap text-sm font-medium"><Avatar user={p} size={24} />{p.full_name}</span>
                  </td>
                  {days.map((d) => {
                    const l = data?.leaves.find((x) => x.user_detail.id === p.id && x.start_date <= d && x.end_date >= d);
                    const dt = fromISODate(d);
                    const weekend = isWeekend(dt);
                    return (
                      <td key={d} className={`p-0.5 ${weekend ? "bg-slate-50" : ""}`}>
                        {l && !weekend && !holidays.has(d) && (
                          <div title={`${p.full_name} · ${l.leave_type_name}`} className={`mx-auto h-6 rounded-md ${l.half_day ? "w-1/2" : "w-full"}`} style={{ background: l.color }} />
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {people.size === 0 && <EmptyState icon={<Palmtree size={26} />} title="Everyone's in" text="No approved leave in these four weeks." />}
          {data && data.holidays.length > 0 && (
            <p className="border-t border-slate-100 px-5 py-3 text-xs text-slate-500">
              <span className="mr-1 inline-block h-2.5 w-2.5 rounded-full bg-amber-400 align-middle" /> Holidays: {data.holidays.map((h) => `${h.name} (${formatDate(h.date)})`).join(" · ")}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function typeSummary(t: LeaveType) {
  const bits = [Number(t.annual_quota) ? `${Number(t.annual_quota)} days / year` : "No limit", t.is_paid ? "Paid" : "Unpaid"];
  if (Number(t.carry_forward_max)) bits.push(`carry ${Number(t.carry_forward_max)}`);
  if (!t.allow_half_day) bits.push("full days only");
  if (t.min_notice_days) bits.push(`${t.min_notice_days}d notice`);
  if (t.document_required_over != null) bits.push(Number(t.document_required_over) ? `document over ${Number(t.document_required_over)}d` : "document always");
  if (t.counts_non_working_days) bits.push("calendar days");
  return bits.join(" · ");
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function PolicyPanel() {
  const qc = useQueryClient();
  const { data: p } = useQuery({ queryKey: ["leave", "policy"], queryFn: () => api<LeavePolicy>("/api/leave/policy/") });
  const save = useMutation({
    mutationFn: (patch: Partial<LeavePolicy>) => api<LeavePolicy>("/api/leave/policy/", { method: "PATCH", json: patch }),
    onSuccess: (d) => { qc.setQueryData(["leave", "policy"], d); qc.invalidateQueries({ queryKey: ["leave"] }); toast.success("Leave policy saved.", { duration: 1500 }); },
    onError: (e) => toast.error((e as Error).message),
  });
  if (!p) return <Skeleton className="h-40 lg:col-span-2" />;
  const toggleDay = (d: number) => save.mutate({ weekend_days: p.weekend_days.includes(d) ? p.weekend_days.filter((x) => x !== d) : [...p.weekend_days, d] });
  return (
    <section className="card overflow-hidden lg:col-span-2">
      <div className="border-b border-slate-100 px-5 py-4">
        <h2 className="font-semibold">Leave policy</h2>
        <p className="text-sm text-slate-500">Company-wide rules.{p.updated_by_detail && p.updated_at && ` Last changed by ${p.updated_by_detail.full_name} ${timeAgo(p.updated_at)}.`}</p>
      </div>
      <div className="grid gap-x-8 gap-y-4 p-5 md:grid-cols-2">
        <div>
          <p className="label">Weekend days</p>
          <div className="flex flex-wrap gap-1.5">
            {WEEKDAYS.map((name, i) => {
              const on = p.weekend_days.includes(i);
              return (
                <button key={name} type="button" aria-pressed={on} onClick={() => toggleDay(i)}
                  className={`h-9 w-12 rounded-lg text-xs font-semibold ring-1 transition ${on ? "bg-slate-800 text-white ring-slate-800" : "bg-surface text-slate-600 ring-slate-200 hover:bg-slate-50"}`}>{name}</button>
              );
            })}
          </div>
          <p className="mt-1 text-xs text-slate-500">Weekend days aren't counted as leave, and don't need a timesheet.</p>
        </div>
        <label className="flex items-center justify-between gap-4 text-sm font-medium">
          <span>Allow half-day leave<span className="block text-xs font-normal text-slate-500">First or second half of a day, counted as 0.5. Each leave type can also turn it off.</span></span>
          <Switch label="Allow half days" checked={p.half_day_enabled} onChange={(v) => save.mutate({ half_day_enabled: v })} />
        </label>
        <Field label="Backdated leave allowed for (days)" htmlFor="pol-back">
          <input id="pol-back" type="number" min={0} max={365} className="input" defaultValue={p.backdate_days} key={`b${p.backdate_days}`}
            onBlur={(e) => Number(e.target.value) !== p.backdate_days && save.mutate({ backdate_days: Number(e.target.value) })} />
          <p className="mt-1 text-xs text-slate-500">Older than this needs HR approval.</p>
        </Field>
        <Field label="Escalate to HR after (days pending)" htmlFor="pol-esc">
          <input id="pol-esc" type="number" min={1} max={30} className="input" defaultValue={p.escalate_after_days} key={`e${p.escalate_after_days}`}
            onBlur={(e) => Number(e.target.value) !== p.escalate_after_days && save.mutate({ escalate_after_days: Number(e.target.value) })} />
          <p className="mt-1 text-xs text-slate-500">Also escalated at once when the manager is on leave.</p>
        </Field>
      </div>
    </section>
  );
}

function LeaveSettings() {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const year = new Date().getFullYear();
  const [holidayYear, setHolidayYear] = useState(String(year));
  const [editing, setEditing] = useState<Partial<LeaveType> | null>(null);
  const [hDate, setHDate] = useState("");
  const [hName, setHName] = useState("");
  const { data: types } = useQuery({ queryKey: ["leave", "types", "all"], queryFn: () => api<LeaveType[]>("/api/leave/types/?all=1") });
  const { data: holidays } = useQuery({ queryKey: ["leave", "holidays", holidayYear], queryFn: () => api<Holiday[]>(`/api/leave/holidays/?year=${holidayYear}`) });
  const ok = (msg: string) => () => { qc.invalidateQueries({ queryKey: ["leave"] }); toast.success(msg); };
  const err = (e: unknown) => toast.error((e as Error).message);

  const saveType = useMutation({
    mutationFn: (t: Partial<LeaveType>) => api(t.id ? `/api/leave/types/${t.id}/` : "/api/leave/types/", { method: t.id ? "PATCH" : "POST", json: t }),
    onSuccess: () => { ok("Leave type saved.")(); setEditing(null); }, onError: err,
  });
  const addHoliday = useMutation({
    mutationFn: () => api("/api/leave/holidays/", { method: "POST", json: { date: hDate, name: hName } }),
    onSuccess: () => { ok("Holiday added.")(); setHDate(""); setHName(""); }, onError: err,
  });
  const delHoliday = useMutation({ mutationFn: (id: number) => api(`/api/leave/holidays/${id}/`, { method: "DELETE" }), onSuccess: ok("Holiday removed."), onError: err });

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <PolicyPanel />
      <section className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div><h2 className="font-semibold">Leave types</h2><p className="text-sm text-slate-500">Yearly allowance per person. 0 = no limit.</p></div>
          <button className="btn-secondary h-9" onClick={() => setEditing({ name: "", code: "", color: PROJECT_COLORS[0], annual_quota: "0", is_paid: true, is_active: true,
            carry_forward_max: "0", allow_half_day: true, counts_non_working_days: false, reason_required: false, document_required_over: null, min_notice_days: 0, max_consecutive_days: "0" })}><Plus size={16} /> Add</button>
        </div>
        <ul className="divide-y divide-slate-100">
          {types?.map((t) => (
            <li key={t.id} className={`flex items-center gap-3 px-5 py-3 ${t.is_active ? "" : "opacity-50"}`}>
              <span className="h-8 w-1.5 rounded-full" style={{ background: t.color }} />
              <button className="min-w-0 flex-1 text-left" onClick={() => setEditing(t)}>
                <span className="block text-sm font-semibold hover:text-brand-700">{t.name} <span className="text-xs font-medium text-slate-400">{t.code}</span></span>
                <span className="block text-xs text-slate-500">{typeSummary(t)}</span>
              </button>
              <Switch size="sm" label={`${t.name} active`} checked={t.is_active} onChange={(v) => saveType.mutate({ id: t.id, is_active: v })} />
            </li>
          ))}
        </ul>
      </section>

      <section className="card overflow-hidden">
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div><h2 className="font-semibold">Holidays</h2><p className="text-sm text-slate-500">Not counted as leave days.</p></div>
          <div className="w-28"><Select aria-label="Year" value={holidayYear} onChange={setHolidayYear}
            options={[year - 1, year, year + 1].map((y) => ({ value: String(y), label: String(y) }))} /></div>
        </div>
        <form className="flex flex-wrap gap-2 border-b border-slate-100 px-5 py-3" onSubmit={(e: FormEvent) => { e.preventDefault(); addHoliday.mutate(); }}>
          <div className="w-44"><DatePicker value={hDate} onChange={setHDate} placeholder="Date" required /></div>
          <input className="input min-w-40 flex-1" placeholder="Holiday name" value={hName} onChange={(e) => setHName(e.target.value)} required />
          <button className="btn-primary" disabled={addHoliday.isPending}><Plus size={16} /> Add</button>
        </form>
        <ul className="max-h-96 divide-y divide-slate-100 overflow-y-auto">
          {holidays?.map((h) => (
            <li key={h.id} className="group flex items-center gap-3 px-5 py-2.5 text-sm">
              <span className="w-28 font-medium text-slate-600">{formatDate(h.date)}</span>
              <span className="flex-1">{h.name}</span>
              <button className="btn-ghost h-8 w-8 p-0 text-slate-400 opacity-0 hover:text-red-600 group-hover:opacity-100" aria-label={`Remove ${h.name}`}
                onClick={async () => {
                  if (await confirm({ title: `Remove ${h.name}?`, message: `${formatDate(h.date)} will count as a normal working day for new leave requests.`, tone: "danger", confirmText: "Remove" })) delHoliday.mutate(h.id);
                }}><Trash2 size={15} /></button>
            </li>
          ))}
          {holidays?.length === 0 && <li className="px-5 py-8 text-center text-sm text-slate-500">No holidays for {holidayYear}.</li>}
        </ul>
      </section>

      <Modal open={!!editing} onClose={() => setEditing(null)} title={editing?.id ? "Edit leave type" : "New leave type"}>
        {editing && (
          <form className="space-y-4" onSubmit={(e: FormEvent) => { e.preventDefault(); saveType.mutate(editing); }}>
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="sm:col-span-2"><Field label="Name" htmlFor="lt-name"><input id="lt-name" className="input" value={editing.name} onChange={(e) => setEditing({ ...editing, name: e.target.value })} required /></Field></div>
              <Field label="Code" htmlFor="lt-code"><input id="lt-code" className="input uppercase" maxLength={10} value={editing.code} onChange={(e) => setEditing({ ...editing, code: e.target.value.toUpperCase() })} required /></Field>
            </div>
            <Field label="Days per year (0 = no limit)" htmlFor="lt-quota">
              <input id="lt-quota" type="number" min={0} step={0.5} className="input" value={editing.annual_quota} onChange={(e) => setEditing({ ...editing, annual_quota: e.target.value })} />
            </Field>
            <div>
              <span className="label">Color</span>
              <div className="flex flex-wrap gap-2">
                {[...PROJECT_COLORS, "#94a3b8"].map((c) => (
                  <button type="button" key={c} onClick={() => setEditing({ ...editing, color: c })} aria-label={`Color ${c}`}
                    className={`h-7 w-7 rounded-full ${editing.color === c ? "ring-2 ring-slate-900 ring-offset-2" : ""}`} style={{ background: c }} />
                ))}
              </div>
            </div>
            <label className="flex items-center justify-between text-sm font-medium">Paid leave
              <Switch label="Paid leave" checked={!!editing.is_paid} onChange={(v) => setEditing({ ...editing, is_paid: v })} /></label>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Carry forward (max days)" htmlFor="lt-cf">
                <input id="lt-cf" type="number" min={0} step={0.5} className="input" disabled={!Number(editing.annual_quota)}
                  value={editing.carry_forward_max ?? "0"} onChange={(e) => setEditing({ ...editing, carry_forward_max: e.target.value })} />
              </Field>
              <Field label="Notice needed (days)" htmlFor="lt-notice">
                <input id="lt-notice" type="number" min={0} className="input" value={editing.min_notice_days ?? 0} onChange={(e) => setEditing({ ...editing, min_notice_days: Number(e.target.value) })} />
              </Field>
              <Field label="Longest in one go (0 = no limit)" htmlFor="lt-max">
                <input id="lt-max" type="number" min={0} step={0.5} className="input" value={editing.max_consecutive_days ?? "0"} onChange={(e) => setEditing({ ...editing, max_consecutive_days: e.target.value })} />
              </Field>
              <Field label="Document when longer than (days)" htmlFor="lt-doc">
                <input id="lt-doc" type="number" min={0} step={0.5} className="input" placeholder="Never"
                  value={editing.document_required_over ?? ""} onChange={(e) => setEditing({ ...editing, document_required_over: e.target.value === "" ? null : e.target.value })} />
              </Field>
            </div>
            <p className="-mt-2 text-xs text-slate-500">Too little notice, too long, or more than the balance: people can still ask, but only HR or a Super Admin can approve it. Empty document field = never; 0 = always.</p>
            <label className="flex items-center justify-between text-sm font-medium">Can be taken as half days
              <Switch label="Half days" checked={!!editing.allow_half_day} onChange={(v) => setEditing({ ...editing, allow_half_day: v })} /></label>
            <label className="flex items-center justify-between text-sm font-medium">
              <span>Count weekends and holidays inside the leave<span className="block text-xs font-normal text-slate-500">For calendar-day leave such as maternity.</span></span>
              <Switch label="Count calendar days" checked={!!editing.counts_non_working_days} onChange={(v) => setEditing({ ...editing, counts_non_working_days: v })} /></label>
            <label className="flex items-center justify-between text-sm font-medium">Reason required
              <Switch label="Reason required" checked={!!editing.reason_required} onChange={(v) => setEditing({ ...editing, reason_required: v })} /></label>
            <div className="flex justify-end gap-2 border-t border-slate-100 pt-4">
              <button type="button" className="btn-secondary" onClick={() => setEditing(null)}>Cancel</button>
              <button className="btn-primary" disabled={saveType.isPending}>Save</button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
