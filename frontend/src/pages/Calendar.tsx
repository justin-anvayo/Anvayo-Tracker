import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarDays, Check, ChevronLeft, ChevronRight, Copy, Link2, Palmtree, Plus, RefreshCw, Sparkles, SquareCheckBig } from "lucide-react";
import { DragEvent, ReactNode, useMemo, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../api";
import { useAuth } from "../auth";
import { useConfirm } from "../confirm";
import { Switch } from "../components/controls";
import CreateIssueModal from "../components/CreateIssueModal";
import { anyOption, projectOptions } from "../components/options";
import Select from "../components/Select";
import { Avatar, Modal, PageHeader, PriorityIcon, TypeIcon } from "../components/ui";
import { STATUS_META } from "../lib/meta";
import { useProjects } from "../lib/queries";
import { addDaysISO, fromISODate, todayISO, toISODate, weekStartISO } from "../lib/time";
import type { IssueStatus, IssueType } from "../types";

interface CalEvent {
  id: string;
  kind: "issue" | "leave" | "holiday";
  start: string;
  end: string;
  title: string;
  color: string;
  link: string | null;
  // issue
  key?: string;
  issue_id?: number;
  status?: IssueStatus;
  type?: IssueType;
  priority?: number;
  project?: string;
  assignee?: string | null;
  mine?: boolean;
  /** Issues only: the current user may change it (e.g. drag it to another day). */
  editable?: boolean;
  // leave
  person?: string;
  leave_type?: string;
  half_day?: boolean;
  tentative?: boolean;
}

type Kind = CalEvent["kind"];
const KIND_META: Record<Kind, { label: string; icon: ReactNode; dot: string }> = {
  issue: { label: "Issue due dates", icon: <SquareCheckBig size={15} />, dot: "bg-brand-500" },
  leave: { label: "Leave", icon: <Palmtree size={15} />, dot: "bg-emerald-500" },
  holiday: { label: "Holidays", icon: <Sparkles size={15} />, dot: "bg-amber-500" },
};
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

const monthStart = (iso: string) => iso.slice(0, 8) + "01";
const inDay = (e: CalEvent, day: string) => e.start <= day && e.end >= day;
const isWeekend = (iso: string) => [0, 6].includes(fromISODate(iso).getDay());

function shiftMonth(iso: string, n: number) {
  const d = fromISODate(monthStart(iso));
  d.setMonth(d.getMonth() + n);
  return toISODate(d);
}

export default function Calendar() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const view = (params.get("view") as "month" | "week") ?? "month";
  const anchor = params.get("date") ?? todayISO();
  const [kinds, setKinds] = useState<Kind[]>(["issue", "leave", "holiday"]);
  const [mine, setMine] = useState(false);
  const [project, setProject] = useState("");
  const [openDay, setOpenDay] = useState<string | null>(null);
  const [createFor, setCreateFor] = useState<string | null>(null);
  const [subscribe, setSubscribe] = useState(false);
  const [dragOver, setDragOver] = useState<string | null>(null);
  const { data: projects } = useProjects();
  const canEdit = !!user?.permissions.edit_issues;
  const today = todayISO();

  // Visible grid: whole weeks covering the month, or one week.
  const days = useMemo(() => {
    const first = view === "month" ? weekStartISO(monthStart(anchor)) : weekStartISO(anchor);
    const count = view === "month" ? 42 : 7;
    return Array.from({ length: count }, (_, i) => addDaysISO(first, i));
  }, [view, anchor]);
  const from = days[0];
  const to = days[days.length - 1];

  const qs = `from=${from}&to=${to}&kinds=${kinds.join(",")}${mine ? "&mine=1" : ""}${project ? `&project=${project}` : ""}`;
  const key = ["calendar", qs];
  const { data: events = [], isFetching } = useQuery({
    queryKey: key,
    queryFn: () => api<CalEvent[]>(`/api/calendar/events/?${qs}`),
    placeholderData: (prev) => prev,
  });

  const go = (patch: Record<string, string>) => setParams({ view, date: anchor, ...patch }, { replace: true });
  const step = (n: number) => go({ date: view === "month" ? shiftMonth(anchor, n) : addDaysISO(anchor, 7 * n) });

  const reschedule = useMutation({
    mutationFn: ({ ev, day }: { ev: CalEvent; day: string }) => api(`/api/issues/${ev.issue_id}/`, { method: "PATCH", json: { due_date: day } }),
    onMutate: async ({ ev, day }) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = qc.getQueryData<CalEvent[]>(key);
      qc.setQueryData<CalEvent[]>(key, (old) => old?.map((e) => (e.id === ev.id ? { ...e, start: day, end: day } : e)));
      return { prev };
    },
    onSuccess: (_d, { ev, day }) => toast.success(`${ev.key} now due ${fromISODate(day).toLocaleDateString(undefined, { day: "numeric", month: "short" })}`),
    onError: (e, _v, ctx) => { qc.setQueryData(key, ctx?.prev); toast.error((e as Error).message); },
    onSettled: () => { qc.invalidateQueries({ queryKey: ["calendar"] }); qc.invalidateQueries({ queryKey: ["issues"] }); qc.invalidateQueries({ queryKey: ["dashboard"] }); },
  });

  const onDrop = (e: DragEvent, day: string) => {
    e.preventDefault();
    setDragOver(null);
    const ev = events.find((x) => x.id === e.dataTransfer.getData("text/plain"));
    if (ev && ev.start !== day) reschedule.mutate({ ev, day });
  };

  const title = view === "month"
    ? fromISODate(monthStart(anchor)).toLocaleDateString(undefined, { month: "long", year: "numeric" })
    : `${fromISODate(from).toLocaleDateString(undefined, { day: "numeric", month: "short" })} – ${fromISODate(to).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
  const inRange = (d: string) => view === "week" || d.slice(0, 7) === anchor.slice(0, 7);
  const counts = { issue: 0, leave: 0, holiday: 0 } as Record<Kind, number>;
  events.forEach((e) => counts[e.kind]++);

  return (
    <div className="mx-auto max-w-[1500px]">
      <PageHeader title="Calendar" subtitle="Due dates, leave and holidays in one place."
        actions={<>
          <button className="btn-secondary" onClick={() => setSubscribe(true)}><Link2 size={16} /> Subscribe</button>
          {canEdit && <button className="btn-primary" onClick={() => setCreateFor(today)}><Plus size={16} /> Issue</button>}
        </>} />

      {/* Toolbar */}
      <div className="card mb-4 flex flex-wrap items-center gap-3 p-3">
        <div className="flex items-center gap-1">
          <button className="btn-ghost h-9 w-9 p-0" onClick={() => step(-1)} aria-label="Previous"><ChevronLeft size={18} /></button>
          <button className="btn-secondary h-9 px-3" onClick={() => go({ date: today })}>Today</button>
          <button className="btn-ghost h-9 w-9 p-0" onClick={() => step(1)} aria-label="Next"><ChevronRight size={18} /></button>
        </div>
        <h2 className="min-w-48 text-lg font-bold tracking-tight">{title}</h2>
        {isFetching && <RefreshCw size={14} className="animate-spin text-slate-400" />}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {(Object.keys(KIND_META) as Kind[]).map((k) => {
            const on = kinds.includes(k);
            return (
              <button key={k} onClick={() => setKinds((ks) => (on ? ks.filter((x) => x !== k) : [...ks, k]))} aria-pressed={on}
                className={`chip cursor-pointer gap-1.5 py-1.5 transition ${on ? "bg-slate-900 text-surface" : "bg-slate-100 text-slate-500 hover:bg-slate-200"}`}>
                <span className={`h-2 w-2 rounded-full ${on ? KIND_META[k].dot : "bg-slate-300"}`} />{KIND_META[k].label}
                <span className={on ? "opacity-60" : ""}>{counts[k] || ""}</span>
              </button>
            );
          })}
          <label className="ml-1 flex items-center gap-2 text-sm font-medium text-slate-600">
            <Switch size="sm" label="Only mine" checked={mine} onChange={setMine} /> Just mine
          </label>
          <div className="w-48"><Select aria-label="Project" value={project} onChange={setProject} options={[anyOption("All projects"), ...projectOptions(projects)]} /></div>
          <div className="flex rounded-lg bg-slate-100 p-1">
            {(["month", "week"] as const).map((v) => (
              <button key={v} onClick={() => go({ view: v })}
                className={`rounded-md px-3 py-1 text-sm font-semibold capitalize transition ${view === v ? "bg-surface text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>{v}</button>
            ))}
          </div>
        </div>
      </div>

      {/* Grid */}
      <div className="card overflow-hidden">
        <div className="grid grid-cols-7 border-b border-slate-100 bg-slate-50/60">
          {WEEKDAYS.map((d, i) => <div key={d} className={`px-3 py-2 text-xs font-semibold uppercase tracking-wider ${i >= 5 ? "text-slate-400" : "text-slate-500"}`}>{d}</div>)}
        </div>
        <div className={`grid grid-cols-7 ${view === "month" ? "auto-rows-[minmax(118px,1fr)]" : "auto-rows-[minmax(420px,1fr)]"}`}>
          {days.map((d) => {
            const dayEvents = events.filter((e) => inDay(e, d));
            const holiday = dayEvents.find((e) => e.kind === "holiday");
            const rest = dayEvents.filter((e) => e.kind !== "holiday");
            const limit = view === "month" ? (holiday ? 2 : 3) : 50;
            const dt = fromISODate(d);
            return (
              <div key={d}
                onDragOver={(e) => { if (canEdit) { e.preventDefault(); setDragOver(d); } }}
                onDragLeave={() => setDragOver((x) => (x === d ? null : x))}
                onDrop={(e) => onDrop(e, d)}
                onClick={() => setOpenDay(d)}
                className={`group relative min-w-0 cursor-pointer border-b border-r border-slate-100 p-1.5 transition-colors [&:nth-child(7n)]:border-r-0
                  ${isWeekend(d) ? "bg-slate-50/70" : ""} ${!inRange(d) ? "opacity-45" : ""} ${dragOver === d ? "bg-brand-50 ring-2 ring-inset ring-brand-300" : "hover:bg-slate-50"}`}>
                <div className="mb-1 flex items-center justify-between px-1">
                  <span className={`flex h-7 min-w-7 items-center justify-center rounded-full px-1 text-sm font-semibold ${d === today ? "bg-brand-600 text-white" : "text-slate-700"}`}>
                    {dt.getDate() === 1 && view === "month" ? dt.toLocaleDateString(undefined, { day: "numeric", month: "short" }) : dt.getDate()}
                  </span>
                  {canEdit && (
                    <button onClick={(e) => { e.stopPropagation(); setCreateFor(d); }} aria-label={`Create issue due ${d}`}
                      className="rounded-md p-1 text-slate-400 opacity-0 transition hover:bg-slate-200 hover:text-slate-700 group-hover:opacity-100"><Plus size={14} /></button>
                  )}
                </div>
                {holiday && (
                  <div className="mb-1 truncate rounded-md bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-700" title={holiday.title}>🎉 {holiday.title}</div>
                )}
                <div className="space-y-1">
                  {rest.slice(0, limit).map((e) => <EventChip key={e.id} e={e} draggable={!!e.editable && e.status !== "done" && e.status !== "cancelled"} onOpen={() => e.link && navigate(e.link)} />)}
                  {rest.length > limit && (
                    <button className="w-full rounded-md px-2 text-left text-[11px] font-semibold text-slate-500 hover:bg-slate-200 hover:text-slate-800"
                      onClick={(ev) => { ev.stopPropagation(); setOpenDay(d); }}>+{rest.length - limit} more</button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
      {canEdit && <p className="mt-3 text-center text-xs text-slate-400">Drag an issue to another day to change its due date · click a day to see everything on it</p>}

      <DayPanel day={openDay} events={openDay ? events.filter((e) => inDay(e, openDay)) : []} onClose={() => setOpenDay(null)}
        onCreate={canEdit ? (d) => { setOpenDay(null); setCreateFor(d); } : undefined} />
      <CreateIssueModal open={!!createFor} dueDate={createFor ?? undefined} onClose={() => { setCreateFor(null); qc.invalidateQueries({ queryKey: ["calendar"] }); }} />
      <SubscribeModal open={subscribe} onClose={() => setSubscribe(false)} />
    </div>
  );
}

function EventChip({ e, draggable, onOpen }: { e: CalEvent; draggable: boolean; onOpen: () => void }) {
  if (e.kind === "leave") {
    return (
      <div onClick={(ev) => ev.stopPropagation()} title={`${e.title}${e.tentative ? " (pending)" : ""}`}
        className={`flex items-center gap-1.5 truncate rounded-md px-1.5 py-0.5 text-[11px] font-medium text-slate-700 ${e.tentative ? "border border-dashed" : ""}`}
        style={{ background: `${e.color}22`, borderColor: e.color }}>
        <Avatar name={e.person} size={16} />
        <span className="truncate">{e.person}{e.half_day ? " (½)" : ""}</span>
      </div>
    );
  }
  const done = e.status === "done" || e.status === "cancelled";
  return (
    <div draggable={draggable} onDragStart={(ev) => { ev.dataTransfer.setData("text/plain", e.id); ev.dataTransfer.effectAllowed = "move"; }}
      onClick={(ev) => { ev.stopPropagation(); onOpen(); }} title={`${e.key} ${e.title}${e.assignee ? ` · ${e.assignee}` : ""}`}
      className={`flex items-center gap-1.5 truncate rounded-md border-l-[3px] bg-surface px-1.5 py-0.5 text-[11px] shadow-xs ring-1 ring-slate-200/70 transition hover:ring-brand-300
        ${draggable ? "cursor-grab active:cursor-grabbing" : "cursor-pointer"} ${done ? "opacity-60" : ""} ${e.mine ? "font-semibold" : ""}`}
      style={{ borderLeftColor: e.color }}>
      {e.type && <TypeIcon type={e.type} size={12} />}
      <span className="shrink-0 text-slate-500">{e.key}</span>
      <span className={`truncate text-slate-800 ${done ? "line-through" : ""}`}>{e.title}</span>
    </div>
  );
}

function DayPanel({ day, events, onClose, onCreate }: { day: string | null; events: CalEvent[]; onClose: () => void; onCreate?: (d: string) => void }) {
  const group = (k: Kind) => events.filter((e) => e.kind === k);
  return (
    <Modal open={!!day} onClose={onClose} title={day ? fromISODate(day).toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" }) : ""}>
      {day && (
        <div className="space-y-5">
          {group("holiday").map((h) => <div key={h.id} className="rounded-xl bg-amber-50 px-4 py-3 text-sm font-semibold text-amber-700 ring-1 ring-amber-200">🎉 {h.title}</div>)}
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">Due this day</h3>
            {group("issue").length ? (
              <ul className="divide-y divide-slate-100 rounded-xl ring-1 ring-slate-200">
                {group("issue").map((e) => (
                  <li key={e.id}>
                    <Link to={e.link!} onClick={onClose} className="flex items-center gap-3 px-3 py-2.5 text-sm hover:bg-slate-50">
                      <span className="h-6 w-1 rounded-full" style={{ background: e.color }} />
                      {e.type && <TypeIcon type={e.type} />}
                      <span className="w-16 shrink-0 text-xs font-semibold text-slate-500">{e.key}</span>
                      <span className={`min-w-0 flex-1 truncate font-medium ${e.status === "done" || e.status === "cancelled" ? "text-slate-400 line-through" : ""}`}>{e.title}</span>
                      {e.priority && <PriorityIcon priority={e.priority} />}
                      {e.status && <span className={`chip ${STATUS_META[e.status].chip}`}>{STATUS_META[e.status].label}</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-400">Nothing due.</p>}
          </section>
          <section>
            <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-500">Away</h3>
            {group("leave").length ? (
              <ul className="space-y-2">
                {group("leave").map((e) => (
                  <li key={e.id} className="flex items-center gap-3 text-sm">
                    <Avatar name={e.person} size={30} />
                    <span className="flex-1 font-medium">{e.person}</span>
                    <span className="chip text-white" style={{ background: e.color }}>{e.leave_type}{e.half_day ? " · ½ day" : ""}</span>
                    {e.tentative && <span className="chip bg-amber-50 text-amber-700 ring-1 ring-amber-200">Pending</span>}
                  </li>
                ))}
              </ul>
            ) : <p className="text-sm text-slate-400">Everyone's in.</p>}
          </section>
          {onCreate && (
            <div className="flex justify-end border-t border-slate-100 pt-4">
              <button className="btn-primary" onClick={() => onCreate(day)}><Plus size={16} /> Create issue due this day</button>
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}

function SubscribeModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const confirm = useConfirm();
  const qc = useQueryClient();
  const [copied, setCopied] = useState(false);
  const { data } = useQuery({ queryKey: ["calendar", "feed"], queryFn: () => api<{ url: string }>("/api/calendar/feed/"), enabled: open });
  const reset = useMutation({
    mutationFn: () => api<{ url: string }>("/api/calendar/feed/", { method: "POST" }),
    onSuccess: (d) => { qc.setQueryData(["calendar", "feed"], d); toast.success("New link created. The old one no longer works."); },
    onError: (e) => toast.error((e as Error).message),
  });
  const copy = async () => {
    if (!data) return;
    await navigator.clipboard.writeText(data.url);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <Modal open={open} onClose={onClose} title="Subscribe in your calendar app">
      <div className="space-y-4 text-sm">
        <div className="flex items-start gap-3 rounded-xl bg-brand-50 p-4 text-brand-700">
          <CalendarDays size={20} className="mt-0.5 shrink-0" />
          <p>Add this link to Google Calendar, Outlook or Apple Calendar to see <b>your issue due dates</b>, team leave and holidays there. It updates automatically.</p>
        </div>
        <div>
          <label className="label" htmlFor="ical-url">Your private link</label>
          <div className="flex gap-2">
            <input id="ical-url" readOnly className="input font-mono text-xs" value={data?.url ?? "Loading…"} onFocus={(e) => e.target.select()} />
            <button className="btn-primary shrink-0" onClick={copy} disabled={!data}>{copied ? <><Check size={16} /> Copied</> : <><Copy size={16} /> Copy</>}</button>
          </div>
          <p className="mt-1.5 text-xs text-slate-500">Anyone with this link can read these events. Don't share it.</p>
        </div>
        <ul className="space-y-1 text-slate-600">
          <li><b>Google Calendar:</b> Other calendars → + → From URL</li>
          <li><b>Outlook:</b> Add calendar → Subscribe from web</li>
          <li><b>Apple Calendar:</b> File → New Calendar Subscription</li>
        </ul>
        <div className="flex justify-between border-t border-slate-100 pt-4">
          <button className="btn-ghost text-red-600 hover:bg-red-50" onClick={async () => {
            if (await confirm({ title: "Reset your calendar link?", message: "Calendars using the current link stop updating. You'll need to subscribe again with the new link.", tone: "warning", confirmText: "Reset link" })) reset.mutate();
          }}><RefreshCw size={15} /> Reset link</button>
          <button className="btn-secondary" onClick={onClose}>Done</button>
        </div>
      </div>
    </Modal>
  );
}
