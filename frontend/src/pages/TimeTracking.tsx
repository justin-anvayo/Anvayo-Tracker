import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronLeft, ChevronRight, Clock, Inbox, Lock, Plus, RotateCcw, Send, Undo2, Users, Wrench, X } from "lucide-react";
import { ReactNode, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Pager, useClientPages } from "../components/Pager";
import { api } from "../api";
import { useAuth } from "../auth";
import DecisionModal from "../components/DecisionModal";
import LogTimeModal from "../components/LogTimeModal";
import { CorrectModal, ReopenModal, TimesheetHistory } from "../components/TimesheetHistory";
import { peopleOptions } from "../components/options";
import Select from "../components/Select";
import { Avatar, EmptyState, PageHeader, Skeleton } from "../components/ui";
import { addDaysISO, fmtMinutes, fromISODate, todayISO, weekLabel, weekStartISO } from "../lib/time";
import type { Page, TimeEntry, Timesheet, TimesheetStatus, UserMini, Week } from "../types";
import { timeAgo } from "../util";

const DAY_TARGET = 8 * 60;

export const SHEET_STATUS: Record<TimesheetStatus, { label: string; chip: string }> = {
  draft: { label: "Not submitted", chip: "bg-slate-100 text-slate-600" },
  submitted: { label: "Waiting for approval", chip: "bg-amber-50 text-amber-700 ring-1 ring-amber-200" },
  approved: { label: "Approved", chip: "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200" },
  rejected: { label: "Sent back", chip: "bg-red-50 text-red-700 ring-1 ring-red-200" },
};

export interface TabDef { key: string; label: string; icon: ReactNode; badge?: number }

export function Tabs({ tabs, active, onChange }: { tabs: TabDef[]; active: string; onChange: (k: string) => void }) {
  return (
    <div className="mb-6 flex gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1">
      {tabs.map((t) => (
        <button key={t.key} onClick={() => onChange(t.key)}
          className={`flex shrink-0 items-center gap-2 rounded-lg px-4 py-2 text-sm font-semibold transition ${active === t.key ? "bg-surface text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
          {t.icon} {t.label}
          {!!t.badge && <span className="rounded-full bg-brand-600 px-1.5 text-[11px] leading-5 text-white">{t.badge}</span>}
        </button>
      ))}
    </div>
  );
}

export default function TimeTracking() {
  const { user } = useAuth();
  const perms = user?.permissions;
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") ?? "mine";
  const week = weekStartISO(params.get("week") ?? todayISO());
  const [logOpen, setLogOpen] = useState(false);

  const { data: approvals } = useQuery({
    queryKey: ["time", "approvals"],
    // Everything waiting (not just the server's first page), paged on screen below.
    queryFn: () => api<Page<Timesheet>>("/api/time/timesheets/?scope=approvals&page_size=500"),
    enabled: !!perms?.approve_time,
  });

  const set = (patch: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };

  const tabs: TabDef[] = [{ key: "mine", label: "My timesheet", icon: <Clock size={16} /> }];
  if (perms?.approve_time) tabs.push({ key: "approvals", label: "Approvals", icon: <Inbox size={16} />, badge: approvals?.count });
  if (perms?.view_team_time) tabs.push({ key: "team", label: "Team", icon: <Users size={16} /> });

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Time tracking" subtitle="Log hours against issues and submit your week for approval."
        actions={perms?.log_time && <button className="btn-primary" onClick={() => setLogOpen(true)}><Plus size={16} /> Log time</button>} />
      {tabs.length > 1 && <Tabs tabs={tabs} active={tab} onChange={(k) => set({ tab: k === "mine" ? null : k, user: null })} />}

      {tab === "approvals" && perms?.approve_time ? (
        <ApprovalList sheets={approvals?.results} onOpen={(s) => set({ tab: "team", user: String(s.user_detail.id), week: s.week_start })} />
      ) : tab === "team" && perms?.view_team_time ? (
        <TeamWeek week={week} userId={params.get("user") ?? ""} onUser={(u) => set({ user: u })} onWeek={(w) => set({ week: w })} />
      ) : (
        <WeekPanel week={week} onWeek={(w) => set({ week: w })} />
      )}
      <LogTimeModal open={logOpen} onClose={() => setLogOpen(false)} />
    </div>
  );
}

function TeamWeek({ week, userId, onUser, onWeek }: { week: string; userId: string; onUser: (u: string) => void; onWeek: (w: string) => void }) {
  const { data: team } = useQuery({ queryKey: ["time", "team"], queryFn: () => api<UserMini[]>("/api/time/team/") });
  return (
    <div>
      <div className="mb-4 max-w-sm">
        <Select aria-label="Person" value={userId} onChange={onUser} searchable placeholder="Choose a person" options={peopleOptions(team)} />
      </div>
      {userId ? <WeekPanel week={week} onWeek={onWeek} userId={userId} />
        : <div className="card"><EmptyState icon={<Users size={26} />} title="Pick a teammate" text="See their logged hours week by week." /></div>}
    </div>
  );
}

function ApprovalList({ sheets, onOpen }: { sheets?: Timesheet[]; onOpen: (s: Timesheet) => void }) {
  const qc = useQueryClient();
  const [deciding, setDeciding] = useState<{ sheet: Timesheet; mode: "approve" | "reject" } | null>(null);
  const decide = useMutation({
    mutationFn: ({ sheet, mode, note }: { sheet: Timesheet; mode: string; note: string }) =>
      api(`/api/time/timesheets/${sheet.id}/${mode}/`, { method: "POST", json: { note } }),
    onSuccess: (_d, v) => {
      qc.invalidateQueries({ queryKey: ["time"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      toast.success(v.mode === "approve" ? "Timesheet approved." : "Timesheet sent back.");
      setDeciding(null);
    },
    onError: (e) => toast.error((e as Error).message),
  });
  const { rows, pager } = useClientPages(sheets);

  if (!sheets) return <Skeleton className="h-40" />;
  if (!sheets.length) return <div className="card"><EmptyState icon={<Check size={26} />} title="Nothing to approve" text="Submitted timesheets from your team appear here." /></div>;
  return (
    <>
      <ul className="card divide-y divide-slate-100 overflow-hidden">
        {rows?.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-4 px-5 py-4">
            <Avatar user={s.user_detail} size={40} />
            <button className="min-w-0 flex-1 text-left" onClick={() => onOpen(s)}>
              <p className="font-semibold text-slate-900 hover:text-brand-700">{s.user_detail.full_name}</p>
              <p className="text-sm text-slate-500">Week of {weekLabel(s.week_start)} · submitted {s.submitted_at ? timeAgo(s.submitted_at) : ""}</p>
            </button>
            <span className="text-right">
              <span className="block text-xl font-bold">{fmtMinutes(s.total_minutes)}</span>
              <span className="block text-xs text-slate-500">logged</span>
            </span>
            <div className="flex gap-2">
              <button className="btn-secondary" onClick={() => onOpen(s)}>View</button>
              <button className="btn-secondary text-red-600" onClick={() => setDeciding({ sheet: s, mode: "reject" })}><X size={16} /> Reject</button>
              <button className="btn-primary" onClick={() => setDeciding({ sheet: s, mode: "approve" })}><Check size={16} /> Approve</button>
            </div>
          </li>
        ))}
        {sheets.length > 0 && <li><Pager {...pager} noun="timesheets" /></li>}
      </ul>
      <DecisionModal open={!!deciding} mode={deciding?.mode ?? "approve"} busy={decide.isPending}
        title={deciding?.mode === "reject" ? "Send timesheet back" : "Approve timesheet"}
        summary={deciding && <><b>{deciding.sheet.user_detail.full_name}</b> · week of {weekLabel(deciding.sheet.week_start)} · <b>{fmtMinutes(deciding.sheet.total_minutes)}</b></>}
        onClose={() => setDeciding(null)} onConfirm={(note) => deciding && decide.mutate({ ...deciding, note })} />
    </>
  );
}

export function WeekPanel({ week, onWeek, userId }: { week: string; onWeek: (w: string) => void; userId?: string }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [logDay, setLogDay] = useState<string | null>(null);
  const [deciding, setDeciding] = useState<"approve" | "reject" | null>(null);
  const [admin, setAdmin] = useState<"reopen" | "correct" | null>(null);
  const today = todayISO();
  const key = ["time", "week", week, userId ?? "me"];
  const { data, isLoading } = useQuery({
    queryKey: key,
    queryFn: () => api<Week>(`/api/time/week/?start=${week}${userId ? `&user=${userId}` : ""}`),
  });

  const refresh = () => { qc.invalidateQueries({ queryKey: ["time"] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); };
  const weekAction = useMutation({
    mutationFn: (op: "submit" | "withdraw") => api(`/api/time/week/${op}/`, { method: "POST", json: { week_start: week } }),
    onSuccess: (_d, op) => { refresh(); toast.success(op === "submit" ? "Week submitted for approval." : "Submission withdrawn."); },
    onError: (e) => toast.error((e as Error).message),
  });
  const decide = useMutation({
    mutationFn: ({ mode, note }: { mode: string; note: string }) =>
      api(`/api/time/timesheets/${data!.timesheet!.id}/${mode}/`, { method: "POST", json: { note } }),
    onSuccess: (_d, v) => { refresh(); toast.success(v.mode === "approve" ? "Timesheet approved." : "Timesheet sent back."); setDeciding(null); },
    onError: (e) => toast.error((e as Error).message),
  });

  const max = Math.max(DAY_TARGET * 1.25, ...(data?.days.map((d) => d.minutes) ?? [0]));
  const workdays = data?.days.filter((d) => d.minutes > 0).length ?? 0;
  const byDay = (date: string) => data?.entries.filter((e) => e.date === date) ?? [];
  const status = data ? SHEET_STATUS[data.status] : null;

  return (
    <div className="space-y-6">
      {/* Week navigator + actions */}
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex items-center rounded-xl border border-slate-200 bg-surface shadow-xs">
          <button className="btn-ghost h-10 rounded-r-none" onClick={() => onWeek(addDaysISO(week, -7))} aria-label="Previous week"><ChevronLeft size={18} /></button>
          <span className="min-w-52 px-2 text-center text-sm font-semibold">{weekLabel(week)}</span>
          <button className="btn-ghost h-10 rounded-l-none" onClick={() => onWeek(addDaysISO(week, 7))} disabled={addDaysISO(week, 7) > today} aria-label="Next week"><ChevronRight size={18} /></button>
        </div>
        {week !== weekStartISO(today) && <button className="btn-secondary" onClick={() => onWeek(weekStartISO(today))}>This week</button>}
        {status && <span className={`chip py-1 ${status.chip}`}>{status.label}</span>}
        <div className="ml-auto flex gap-2">
          {data?.can_withdraw && <button className="btn-secondary" onClick={() => weekAction.mutate("withdraw")}><Undo2 size={16} /> Withdraw</button>}
          {data?.can_submit && <button className="btn-primary" onClick={() => weekAction.mutate("submit")} disabled={weekAction.isPending}><Send size={16} /> Submit week</button>}
          {data?.can_reopen && <button className="btn-secondary" onClick={() => setAdmin("reopen")} title="Send the approved week back to the employee"><RotateCcw size={16} /> Reopen</button>}
          {data?.can_correct && <button className="btn-secondary" onClick={() => setAdmin("correct")} title="Fix entries without unlocking; recorded in the history"><Wrench size={16} /> Correct entries</button>}
          {data?.can_review && <>
            <button className="btn-secondary text-red-600" onClick={() => setDeciding("reject")}><X size={16} /> Send back</button>
            <button className="btn-primary" onClick={() => setDeciding("approve")}><Check size={16} /> Approve</button>
          </>}
        </div>
      </div>

      {data?.status === "rejected" && data.timesheet?.note && (
        <div className="rounded-xl bg-red-50 px-4 py-3 text-sm text-red-700 ring-1 ring-red-200">
          <b>{data.timesheet.reviewer_detail?.full_name ?? "Your manager"} sent this week back:</b> {data.timesheet.note}{/[.!?]$/.test(data.timesheet.note) ? "" : "."} {userId ? "Waiting for them to fix it and submit again." : "Fix the entries and submit again."}
        </div>
      )}
      {data?.status === "approved" && (
        <div className="flex items-start gap-2 rounded-xl bg-emerald-50 px-4 py-3 text-sm text-emerald-700 ring-1 ring-emerald-200">
          <Lock size={15} className="mt-0.5 shrink-0" />
          <span>Approved by <b>{data.timesheet?.reviewer_detail?.full_name ?? "a manager"}</b>{data.timesheet?.reviewed_at && <> {timeAgo(data.timesheet.reviewed_at)}</>}. This week is locked{userId ? "" : ". If something is wrong, ask your manager or an administrator, who can reopen or correct it"}.</span>
        </div>
      )}

      {/* Summary */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {[
          ["Total this week", data ? fmtMinutes(data.total) : "…", data ? `expected ${fmtMinutes(data.expected_minutes)}${data.total < data.expected_minutes ? ` · ${fmtMinutes(data.expected_minutes - data.total)} short` : ""}` : "…"],
          ["Billable", data ? fmtMinutes(data.billable) : "…", data?.total ? `${Math.round((data.billable / data.total) * 100)}% of logged` : "—"],
          ["Average per day", data && workdays ? fmtMinutes(Math.round(data.total / workdays)) : "–", `${workdays} day${workdays === 1 ? "" : "s"} logged`],
          ["Entries", data ? String(data.entries.length) : "…", "time entries"],
        ].map(([label, value, hint]) => (
          <div key={label} className="card p-4">
            <p className="text-sm font-medium text-slate-500">{label}</p>
            <p className="mt-1 text-2xl font-bold tracking-tight">{value}</p>
            <p className="text-xs text-slate-500">{hint}</p>
          </div>
        ))}
      </div>

      {/* Day bars */}
      <div className="card p-5">
        <div className="grid grid-cols-7 gap-2 sm:gap-4">
          {(data?.days ?? Array.from({ length: 7 }, (_, i) => ({ date: addDaysISO(week, i), minutes: 0 }))).map((d) => {
            const dt = fromISODate(d.date);
            const future = d.date > today;
            const isToday = d.date === today;
            const day: Week["days"][number] = d;
            const off = day.off ?? null;
            const fullyOff = !!off && (day.off_fraction ?? 1) >= 1;
            const target = fullyOff ? 0 : off ? DAY_TARGET / 2 : DAY_TARGET;
            const pct = (d.minutes / max) * 100;
            return (
              <button key={d.date} disabled={!data?.can_edit || future} onClick={() => setLogDay(d.date)}
                title={[off, data?.can_edit && !future ? "Log time for this day" : ""].filter(Boolean).join(" · ") || undefined}
                className={`group flex flex-col items-center gap-2 rounded-xl p-2 transition ${data?.can_edit && !future ? "hover:bg-slate-50" : "cursor-default"} ${fullyOff && !d.minutes ? "opacity-60" : ""}`}>
                <span className="text-sm font-bold">{fmtMinutes(d.minutes, true)}</span>
                <div className={`relative flex h-32 w-full max-w-12 items-end overflow-hidden rounded-lg ${fullyOff ? "bg-[repeating-linear-gradient(135deg,var(--color-slate-100)_0_6px,var(--color-slate-200)_6px_8px)]" : "bg-slate-100"}`}>
                  {target > 0 && <div className="absolute inset-x-0 border-t border-dashed border-slate-300" style={{ bottom: `${(target / max) * 100}%` }} />}
                  <div className={`w-full rounded-lg transition-all ${target && d.minutes >= target ? "bg-emerald-500" : "bg-brand-500"}`} style={{ height: `${pct}%` }} />
                  {data?.can_edit && !future && <Plus size={16} className="absolute inset-x-0 top-2 mx-auto text-slate-400 opacity-0 transition group-hover:opacity-100" />}
                </div>
                <span className={`text-xs font-semibold ${isToday ? "rounded-full bg-brand-600 px-2 text-white" : fullyOff ? "text-slate-400" : "text-slate-600"}`}>
                  {dt.toLocaleDateString(undefined, { weekday: "short" })} {dt.getDate()}
                </span>
                <span className={`line-clamp-1 h-4 text-[11px] ${off && off !== "Weekend" ? "text-amber-600" : "text-slate-400"}`}>{off ?? ""}</span>
              </button>
            );
          })}
        </div>
        <p className="mt-3 text-center text-xs text-slate-400">Dashed line = expected hours (8h, 4h on a half day off){data?.can_edit ? " · click a day to log time" : ""}</p>
      </div>

      {/* Entries */}
      {isLoading ? <Skeleton className="h-40" /> : data && data.entries.length === 0 ? (
        <div className="card"><EmptyState icon={<Clock size={26} />} title="No time logged this week"
          text={data.can_edit ? "Click a day above or use Log time to add your first entry." : "Nothing was logged for this week."} /></div>
      ) : (
        <div className="space-y-4">
          {data?.days.filter((d) => byDay(d.date).length).map((d) => (
            <section key={d.date} className="card overflow-hidden">
              <div className="flex items-center justify-between border-b border-slate-100 bg-slate-50/60 px-5 py-2.5 text-sm">
                <span className="font-semibold">{fromISODate(d.date).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "short" })}</span>
                <span className="font-semibold text-slate-600">{fmtMinutes(d.minutes)}</span>
              </div>
              <ul className="divide-y divide-slate-100">
                {byDay(d.date).map((e) => (
                  <li key={e.id}>
                    <button disabled={!data.can_edit} onClick={() => setEditing(e)}
                      className={`flex w-full items-center gap-3 px-5 py-3 text-left ${data.can_edit ? "hover:bg-slate-50" : "cursor-default"}`}>
                      <span className="h-8 w-1 shrink-0 rounded-full" style={{ background: e.project_color ?? "#94a3b8" }} />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium text-slate-800">
                          {e.issue_key ? <Link to={`/issues/${e.issue}`} onClick={(ev) => ev.stopPropagation()} className="mr-1.5 font-semibold text-brand-600 hover:underline">{e.issue_key}</Link> : null}
                          {e.issue_title ?? e.description}
                        </span>
                        <span className="block truncate text-xs text-slate-500">{e.issue_title ? e.description : e.project_name ?? "General"}</span>
                      </span>
                      {!e.billable && <span className="chip bg-slate-100 text-slate-500">Non-billable</span>}
                      <span className="w-16 text-right text-sm font-bold">{fmtMinutes(e.minutes)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      {data && <TimesheetHistory data={data} refresh={refresh} />}

      <LogTimeModal open={!!editing || !!logDay} entry={editing} date={logDay ?? undefined} onClose={() => { setEditing(null); setLogDay(null); }} />
      <DecisionModal open={!!deciding} mode={deciding ?? "approve"} busy={decide.isPending}
        title={deciding === "reject" ? "Send timesheet back" : "Approve timesheet"}
        summary={data && <>Week of {weekLabel(week)} · <b>{fmtMinutes(data.total)}</b> logged</>}
        noteHint={deciding === "reject" ? "Tell them what to fix. They see this and can reply in the comments." : undefined}
        onClose={() => setDeciding(null)} onConfirm={(note) => deciding && decide.mutate({ mode: deciding, note })} />
      {data?.timesheet && <>
        <ReopenModal open={admin === "reopen"} data={data} onClose={() => setAdmin(null)} refresh={refresh} />
        <CorrectModal open={admin === "correct"} data={data} onClose={() => setAdmin(null)} refresh={refresh} />
      </>}
    </div>
  );
}
