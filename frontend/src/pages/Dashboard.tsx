import { useQuery } from "@tanstack/react-query";
import {
  Activity as ActivityIcon, AlertTriangle, Bug, Building2, CalendarClock, CheckCircle2, CircleDot,
  ClipboardCheck, Clock, FolderKanban, Inbox, Loader, Mail, Megaphone, Palmtree, Plane, Plus, Target, UserCheck, UserPlus, Users,
} from "lucide-react";
import { useState } from "react";
import { Link } from "react-router-dom";
import { Area, AreaChart, CartesianGrid, Cell, Pie, PieChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api } from "../api";
import { useAuth } from "../auth";
import { Panel, StatCard, ViewAll } from "../components/cards";
import CreateIssueModal from "../components/CreateIssueModal";
import { RoleBadge } from "../components/RoleBadge";
import { Avatar, DueDate, EmptyState, PriorityIcon, Skeleton, StatusChip, TypeIcon } from "../components/ui";
import { PRIORITY_META, STATUS_META, TYPE_META } from "../lib/meta";
import type { Activity, Employee, Issue, IssueStatus, IssueType, UserMini } from "../types";
import { fmtMinutes } from "../lib/time";
import { formatDate, timeAgo } from "../util";

interface Bucket<K = string> { key: K; label: string; count: number }
interface PersonMini { id: number; name: string; designation: string; department: string; join_date: string; photo: string | null }
interface PeopleData {
  headcount: number; active: number; on_leave: number; joined_30d: number; upcoming: number; pending_invites: number;
  by_department: { id: number; name: string; count: number }[];
  recent_joiners: PersonMini[];
  upcoming_joiners: PersonMini[];
}
interface MyStrip {
  week_minutes: number;
  week_status: "draft" | "submitted" | "approved" | "rejected";
  leave_left: number;
  my_pending_leave: number;
  approvals: { leave: number; time: number };
  next_leave: { start_date: string; end_date: string; type: string } | null;
}
interface DashboardData {
  scope: "all" | "member";
  me: MyStrip;
  people: PeopleData | null;
  totals: Record<
    "total" | "open" | "todo" | "in_progress" | "in_review" | "done" | "overdue" | "bugs_open" | "mine_open" |
    "unassigned" | "done_this_week" | "projects" | "employees" | "departments" | "unread", number>;
  by_status: Bucket<IssueStatus>[];
  by_priority: Bucket<number>[];
  by_type: Bucket<IssueType>[];
  trend: { date: string; created: number; resolved: number }[];
  projects: { id: number; key: string; name: string; color: string; open: number; done: number }[];
  workload: { user: UserMini; open: number }[];
  my_issues: Issue[];
  due_soon: Issue[];
  activity: Activity[];
}

const CREATED = "#8c5db4";
const RESOLVED = "#10b981";

function greeting() {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function ChartTooltip({ active, payload, label }: { active?: boolean; payload?: { name: string; value: number; color: string }[]; label?: string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-slate-200 bg-surface px-3 py-2 text-sm shadow-lg">
      {label && <p className="mb-1 font-semibold text-slate-900">{new Date(label).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}</p>}
      {payload.map((p) => (
        <p key={p.name} className="flex items-center gap-2 text-slate-600">
          <span className="h-2.5 w-2.5 rounded-sm" style={{ background: p.color }} />
          {p.name}<span className="ml-auto pl-4 font-semibold text-slate-900">{p.value}</span>
        </p>
      ))}
    </div>
  );
}

function IssueRow({ issue }: { issue: Issue }) {
  return (
    <Link to={`/issues/${issue.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2.5 hover:bg-slate-50">
      <TypeIcon type={issue.type} />
      <span className="w-16 shrink-0 text-xs font-semibold text-slate-500">{issue.key}</span>
      <span className="min-w-0 flex-1 truncate text-sm font-medium text-slate-800">{issue.title}</span>
      <span className="hidden text-xs sm:block"><DueDate due={issue.due_date} status={issue.status} /></span>
      <PriorityIcon priority={issue.priority} />
      <span className="hidden md:block"><StatusChip status={issue.status} /></span>
    </Link>
  );
}

export default function Dashboard() {
  const { user } = useAuth();
  const [creating, setCreating] = useState(false);
  const { data, isLoading } = useQuery({
    queryKey: ["dashboard"],
    queryFn: () => api<DashboardData>("/api/dashboard/"),
    refetchInterval: 60_000,
  });
  const t = data?.totals;
  const completion = t && t.total ? Math.round((t.done / t.total) * 100) : 0;
  const maxPriority = Math.max(1, ...(data?.by_priority.map((p) => p.count) ?? [1]));
  const maxWorkload = Math.max(1, ...(data?.workload.map((w) => w.open) ?? [1]));
  // Fixed order validated for colour-blind separation: bug, task, story, epic
  const types = (["bug", "task", "story", "epic"] as IssueType[]).map((k) => data?.by_type.find((b) => b.key === k) ?? { key: k, label: TYPE_META[k].label, count: 0 });
  const typeTotal = Math.max(1, types.reduce((s, b) => s + b.count, 0));
  const isHR = user?.role === "hr";
  const ghostBtn = "btn bg-white/15 text-white ring-1 ring-surface/30 hover:bg-white/25";
  const people = data?.people ? <PeopleOverview p={data.people} /> : null;

  return (
    <div className="mx-auto max-w-7xl space-y-6">
      {/* Hero */}
      <div className="theme-fixed relative overflow-hidden rounded-3xl bg-gradient-to-br from-[#2A1245] via-[#3D1F60] to-[#7A4FA3] p-6 text-white shadow-xl shadow-brand-600/20 md:p-8">
        <div className="absolute -right-16 -top-16 h-64 w-64 rounded-full bg-white/10 blur-2xl" />
        <div className="absolute bottom-0 right-40 h-40 w-40 rounded-full bg-fuchsia-300/20 blur-2xl" />
        <div className="relative flex flex-wrap items-center justify-between gap-6">
          <div>
            <p className="text-sm font-medium text-white/80">{new Date().toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long" })}</p>
            <h1 className="mt-1 text-2xl font-bold tracking-tight md:text-3xl">{greeting()}, {user?.first_name || user?.full_name} 👋</h1>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-white/80">
              {user && <span className="theme-fixed rounded-full bg-white px-0.5 py-0.5"><RoleBadge role={user.role} /></span>}
              {data && (data.scope === "all"
                ? <>Showing all {t?.projects} project{t?.projects === 1 ? "" : "s"}</>
                : <>Showing the {t?.projects} project{t?.projects === 1 ? "" : "s"} you're a member of</>)}
            </p>
            <p className="mt-2 text-white/80">
              {isHR && data?.people ? <>
                <strong className="text-white">{data.people.headcount}</strong> people on the team
                {data.people.pending_invites > 0 && <> · <strong className="text-white">{data.people.pending_invites}</strong> haven't activated their account yet</>}.
              </> : <>You have <strong className="text-white">{t?.mine_open ?? "…"}</strong> open issue{t?.mine_open === 1 ? "" : "s"} assigned to you
              {t && t.overdue > 0 && <> · <strong className="text-white">{t.overdue}</strong> overdue {data?.scope === "all" ? "across the team" : "in your projects"}</>}.
              </>}
            </p>
            <div className="mt-5 flex flex-wrap gap-2">
              {isHR ? <>
                <Link to="/employees/new" className="btn bg-surface text-brand-700 shadow-sm hover:bg-brand-50"><UserPlus size={16} /> Register employee</Link>
                <Link to="/notifications?announce=1" className={ghostBtn}><Megaphone size={16} /> Announcement</Link>
                <Link to="/employees?view=overview" className={ghostBtn}>People overview</Link>
              </> : <>
                {user?.permissions.edit_issues && (
                  <button onClick={() => setCreating(true)} className="btn bg-surface text-brand-700 shadow-sm hover:bg-brand-50"><Plus size={16} /> Create issue</button>
                )}
                {user?.permissions.manage_projects && <Link to="/projects?new=1" className={ghostBtn}><FolderKanban size={16} /> New project</Link>}
                {user?.permissions.edit_issues && <Link to="/issues?mine=1" className={ghostBtn}>My tasks</Link>}
                <Link to="/projects" className={ghostBtn}>Boards</Link>
              </>}
            </div>
          </div>
          <div className="flex items-center gap-4 rounded-2xl bg-white/10 p-4 ring-1 ring-surface/20 backdrop-blur">
            <div className="relative h-20 w-20">
              <svg viewBox="0 0 36 36" className="h-20 w-20 -rotate-90">
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="rgb(255 255 255 / 0.2)" strokeWidth="3.5" />
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="white" strokeWidth="3.5" strokeLinecap="round"
                  strokeDasharray={`${(completion / 100) * 97.4} 97.4`} className="transition-all duration-700" />
              </svg>
              <span className="absolute inset-0 flex items-center justify-center text-lg font-bold">{completion}%</span>
            </div>
            <div className="text-sm">
              <p className="font-semibold">Overall completion</p>
              <p className="text-white/80">{t?.done ?? 0} of {t?.total ?? 0} issues done</p>
              <p className="text-white/80">{t?.done_this_week ?? 0} resolved in the last 7 days</p>
            </div>
          </div>
        </div>
      </div>

      {user?.employee_id && <ProfileNudge id={user.employee_id} />}

      {data?.me && <MyWeek me={data.me} />}

      {isHR && people}

      {isHR && <h2 className="pt-2 text-lg font-bold tracking-tight text-slate-900">Work overview</h2>}

      {/* Primary counts */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Open tasks" value={t?.open} icon={<CircleDot size={20} />} tone="bg-gradient-to-br from-indigo-500 to-violet-600"
          hint={<>{t?.todo ?? 0} to do · {t?.unassigned ?? 0} unassigned</>} to="/issues?status=open" />
        <StatCard label="In progress" value={t ? t.in_progress + t.in_review : undefined} icon={<Loader size={20} />} tone="bg-gradient-to-br from-sky-500 to-blue-600"
          hint={<>{t?.in_progress ?? 0} in progress · {t?.in_review ?? 0} in review</>} to="/issues?status=in_progress" />
        <StatCard label="Completed" value={t?.done} icon={<CheckCircle2 size={20} />} tone="bg-gradient-to-br from-emerald-500 to-teal-600"
          hint={<span className="font-medium text-emerald-600">+{t?.done_this_week ?? 0} this week</span>} to="/issues?status=done" />
        <StatCard label="Overdue" value={t?.overdue} icon={<AlertTriangle size={20} />} tone="bg-gradient-to-br from-rose-500 to-red-600"
          hint={t?.overdue ? "Past due date and not done" : "Nothing overdue 🎉"} to="/issues?overdue=1" />
      </div>

      {/* Secondary counts */}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        {[
          { label: "My open", value: t?.mine_open, icon: UserCheck, color: "text-brand-600 bg-brand-50", to: "/issues?mine=1" },
          { label: "Open bugs", value: t?.bugs_open, icon: Bug, color: "text-rose-600 bg-rose-50", to: "/bugs?tab=list&open=1" },
          { label: "Projects", value: t?.projects, icon: FolderKanban, color: "text-violet-600 bg-violet-50", to: "/projects" },
          { label: "Employees", value: t?.employees, icon: Users, color: "text-teal-600 bg-teal-50", to: "/employees" },
          { label: "Departments", value: t?.departments, icon: Building2, color: "text-amber-600 bg-amber-50", to: "/departments" },
          { label: "Unread alerts", value: t?.unread, icon: Inbox, color: "text-sky-600 bg-sky-50", to: "/notifications" },
        ].map(({ label, value, icon: Icon, color, to }) => (
          <Link key={label} to={to} className="card flex items-center gap-3 p-4 transition hover:-translate-y-0.5 hover:shadow-lg">
            <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${color}`}><Icon size={20} /></span>
            <span className="min-w-0">
              <span className="block text-xl font-bold leading-tight">{value ?? "–"}</span>
              <span className="block truncate text-xs font-medium text-slate-500">{label}</span>
            </span>
          </Link>
        ))}
      </div>

      {/* Charts */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Panel title="Created vs resolved · last 14 days" className="lg:col-span-2"
          action={
            <div className="flex items-center gap-4 text-xs font-medium text-slate-600">
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: CREATED }} />Created</span>
              <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm" style={{ background: RESOLVED }} />Resolved</span>
            </div>
          }>
          {isLoading ? <Skeleton className="h-64" /> : (
            <div className="h-64">
              <ResponsiveContainer width="100%" height="100%">
                <AreaChart data={data?.trend} margin={{ top: 10, right: 8, left: -20, bottom: 0 }}>
                  <defs>
                    <linearGradient id="gCreated" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={CREATED} stopOpacity={0.25} /><stop offset="100%" stopColor={CREATED} stopOpacity={0} /></linearGradient>
                    <linearGradient id="gResolved" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor={RESOLVED} stopOpacity={0.25} /><stop offset="100%" stopColor={RESOLVED} stopOpacity={0} /></linearGradient>
                  </defs>
                  <CartesianGrid vertical={false} stroke="var(--color-slate-100)" />
                  <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "var(--color-slate-500)" }}
                    tickFormatter={(d) => new Date(d).toLocaleDateString(undefined, { day: "numeric", month: "short" })} interval="preserveStartEnd" minTickGap={24} />
                  <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 12, fill: "var(--color-slate-500)" }} />
                  <Tooltip content={<ChartTooltip />} cursor={{ stroke: "var(--color-slate-300)", strokeDasharray: "4 4" }} />
                  <Area isAnimationActive={false} type="monotone" dataKey="created" name="Created" stroke={CREATED} strokeWidth={2} fill="url(#gCreated)" activeDot={{ r: 5, strokeWidth: 2, stroke: "var(--color-surface)" }} />
                  <Area isAnimationActive={false} type="monotone" dataKey="resolved" name="Resolved" stroke={RESOLVED} strokeWidth={2} fill="url(#gResolved)" activeDot={{ r: 5, strokeWidth: 2, stroke: "var(--color-surface)" }} />
                </AreaChart>
              </ResponsiveContainer>
            </div>
          )}
        </Panel>

        <Panel title="Issues by status">
          {isLoading ? <Skeleton className="h-64" /> : (
            <div className="flex h-full flex-col">
              <div className="relative h-44">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie data={data?.by_status} dataKey="count" nameKey="label" innerRadius="68%" outerRadius="100%" paddingAngle={2} stroke="var(--color-surface)" strokeWidth={2} cornerRadius={4}>
                      {data?.by_status.map((s) => <Cell key={s.key} fill={STATUS_META[s.key].color} />)}
                    </Pie>
                    <Tooltip content={({ active, payload }) => active && payload?.length ? (
                      <div className="rounded-lg border border-slate-200 bg-surface px-3 py-2 text-sm shadow-lg">
                        <span className="font-semibold">{payload[0].name}</span>: {payload[0].value as number}
                      </div>
                    ) : null} />
                  </PieChart>
                </ResponsiveContainer>
                <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                  <span className="text-3xl font-bold">{t?.total ?? 0}</span>
                  <span className="text-xs font-medium text-slate-500">total issues</span>
                </div>
              </div>
              <ul className="mt-4 grid grid-cols-2 gap-2">
                {data?.by_status.map((s) => (
                  <li key={s.key}>
                    <Link to={`/issues?status=${s.key}`} className="flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm hover:bg-slate-50">
                      <span className="h-2.5 w-2.5 rounded-sm" style={{ background: STATUS_META[s.key].color }} />
                      <span className="text-slate-600">{s.label}</span>
                      <span className="ml-auto font-semibold">{s.count}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      </div>

      {/* My work + workload */}
      <div className="grid gap-6 lg:grid-cols-3">
        <Panel title="Assigned to me" action={<ViewAll to="/issues?mine=1" />} className="lg:col-span-2">
          {isLoading ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-10" />)}</div>
            : data?.my_issues.length ? <div className="-mx-2 divide-y divide-slate-100">{data.my_issues.map((i) => <IssueRow key={i.id} issue={i} />)}</div>
            : <EmptyState icon={<Target size={26} />} title="You're all clear" text="No open issues are assigned to you right now." />}
        </Panel>

        <Panel title={data?.scope === "member" ? "Workload in my projects" : "Team workload"} action={<span className="text-xs text-slate-500">open issues</span>}>
          {data?.workload.length ? (
            <ul className="space-y-3.5">
              {data.workload.map((w) => (
                <li key={w.user.id}>
                  <Link to={`/issues?assignee=${w.user.id}`} className="flex items-center gap-3 rounded-lg hover:opacity-80">
                    <Avatar user={w.user} size={30} />
                    <div className="min-w-0 flex-1">
                      <div className="mb-1 flex justify-between text-sm">
                        <span className="truncate font-medium text-slate-700">{w.user.full_name}</span>
                        <span className="font-semibold">{w.open}</span>
                      </div>
                      <div className="h-1.5 rounded-full bg-slate-100">
                        <div className="h-full rounded-full bg-gradient-to-r from-brand-600 to-brand-400" style={{ width: `${(w.open / maxWorkload) * 100}%` }} />
                      </div>
                    </div>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="py-8 text-center text-sm text-slate-500">No open assigned work.</p>}
        </Panel>
      </div>

      {/* Breakdowns */}
      <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
        <Panel title="Project progress" action={<ViewAll to="/projects" />}>
          {data?.projects.length ? (
            <ul className="space-y-4">
              {data.projects.map((p) => {
                const total = p.open + p.done;
                const pct = total ? Math.round((p.done / total) * 100) : 0;
                return (
                  <li key={p.id}>
                    <Link to={`/projects/${p.id}`} className="block hover:opacity-80">
                      <div className="mb-1.5 flex items-center gap-2 text-sm">
                        <span className="flex h-6 w-6 items-center justify-center rounded-md text-[10px] font-bold text-white" style={{ background: p.color }}>{p.key.slice(0, 2)}</span>
                        <span className="truncate font-medium text-slate-700">{p.name}</span>
                        <span className="ml-auto text-xs text-slate-500">{p.done}/{total}</span>
                        <span className="w-9 text-right font-semibold">{pct}%</span>
                      </div>
                      <div className="h-2 rounded-full bg-slate-100">
                        <div className="h-full rounded-full transition-all" style={{ width: `${pct}%`, background: p.color }} />
                      </div>
                    </Link>
                  </li>
                );
              })}
            </ul>
          ) : <p className="py-8 text-center text-sm text-slate-500">No projects yet.</p>}
        </Panel>

        <Panel title="By priority">
          <ul className="space-y-3">
            {[...(data?.by_priority ?? [])].reverse().map((p) => (
              <li key={p.key} className="flex items-center gap-3 text-sm">
                <PriorityIcon priority={p.key} />
                <span className="w-16 text-slate-600">{PRIORITY_META[p.key].label}</span>
                <div className="h-2 flex-1 rounded-full bg-slate-100">
                  <div className="h-full rounded-full bg-brand-500" style={{ width: `${(p.count / maxPriority) * 100}%` }} />
                </div>
                <span className="w-8 text-right font-semibold">{p.count}</span>
              </li>
            ))}
          </ul>
        </Panel>

        <Panel title="Tasks and bugs by type">
          <div className="mb-4 flex h-3 gap-0.5 overflow-hidden rounded-full">
            {types.filter((b) => b.count).map((b) => (
              <div key={b.key} title={`${b.label}: ${b.count}`} style={{ width: `${(b.count / typeTotal) * 100}%`, background: TYPE_META[b.key].color }} />
            ))}
          </div>
          <ul className="grid grid-cols-2 gap-3">
            {types.map((b) => (
              <li key={b.key}>
                <Link to={b.key === "bug" ? "/bugs?tab=list" : `/issues?type=${b.key}`} className="flex items-center gap-2.5 rounded-xl border border-slate-100 p-3 hover:bg-slate-50">
                  <TypeIcon type={b.key} size={22} />
                  <span>
                    <span className="block text-lg font-bold leading-tight">{b.count}</span>
                    <span className="block text-xs text-slate-500">{b.label}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
      </div>

      {/* Due soon + activity */}
      <div className="grid gap-6 lg:grid-cols-2">
        <Panel title="Due in the next 7 days" action={<CalendarClock size={18} className="text-slate-400" />}>
          {data?.due_soon.length ? <div className="-mx-2 divide-y divide-slate-100">{data.due_soon.map((i) => <IssueRow key={i.id} issue={i} />)}</div>
            : <p className="py-8 text-center text-sm text-slate-500">Nothing due this week.</p>}
        </Panel>

        <Panel title="Recent activity" action={<ActivityIcon size={18} className="text-slate-400" />}>
          {data?.activity.length ? (
            <ol className="relative space-y-4 before:absolute before:bottom-2 before:left-[15px] before:top-2 before:w-px before:bg-slate-200">
              {data.activity.map((a) => (
                <li key={a.id} className="relative flex gap-3">
                  <Avatar user={a.actor_detail} size={30} ring />
                  <div className="min-w-0 text-sm">
                    <p className="text-slate-700">
                      <span className="font-semibold text-slate-900">{a.actor_detail?.full_name ?? "Someone"}</span>{" "}
                      {a.action === "created" ? "created" : a.action === "commented" ? "commented on" : `changed ${a.action} of`}{" "}
                      <Link to={`/issues/${a.issue_id}`} className="font-medium text-brand-600 hover:underline">{a.issue_key}</Link>
                    </p>
                    <p className="truncate text-slate-500">{a.action === "created" ? a.issue_title : a.detail}</p>
                    <p className="text-xs text-slate-400">{timeAgo(a.created_at)}</p>
                  </div>
                </li>
              ))}
            </ol>
          ) : <p className="py-8 text-center text-sm text-slate-500">No activity yet.</p>}
        </Panel>
      </div>

      {!isHR && people && <>
        <div className="flex items-center justify-between pt-2">
          <h2 className="text-lg font-bold tracking-tight text-slate-900">People overview</h2>
          {user?.permissions.manage_employees && <ViewAll to="/employees?view=overview" />}
        </div>
        {people}
      </>}

      <CreateIssueModal open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}

/** Asks people to finish their own profile (photo, phone, skills, emergency contact) until it's complete. */
function ProfileNudge({ id }: { id: number }) {
  const { data: me } = useQuery({ queryKey: ["employee", String(id)], queryFn: () => api<Employee>(`/api/employees/${id}/`) });
  const pc = me?.profile_completion;
  if (!me || !pc || pc.percent >= 100 || me.status === "resigned") return null;
  return (
    <Link to={`/employees/${id}`} className="card flex flex-wrap items-center gap-4 p-4 transition hover:-translate-y-0.5 hover:shadow-lg">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600"><UserCheck size={22} /></span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold text-slate-900">Your profile is {pc.percent}% complete</span>
        <span className="block truncate text-sm text-slate-500">Add your {pc.missing.join(", ").toLowerCase()}.</span>
      </span>
      <span className="h-2 w-32 rounded-full bg-slate-100"><span className="block h-full rounded-full bg-brand-500" style={{ width: `${pc.percent}%` }} /></span>
      <span className="btn-secondary">Complete profile</span>
    </Link>
  );
}

function PeopleOverview({ p }: { p: PeopleData }) {
  const max = Math.max(1, ...p.by_department.map((d) => d.count));
  const Person = ({ e, upcoming }: { e: PersonMini; upcoming?: boolean }) => (
    <Link to={`/employees/${e.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-50">
      <Avatar name={e.name} photo={e.photo} size={34} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold text-slate-800">{e.name}</span>
        <span className="block truncate text-xs text-slate-500">{e.designation} · {e.department}</span>
      </span>
      <span className={`chip ${upcoming ? "bg-amber-50 text-amber-700" : "bg-slate-100 text-slate-600"}`}>{formatDate(e.join_date)}</span>
    </Link>
  );
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <StatCard label="Headcount" value={p.headcount} icon={<Users size={20} />} tone="bg-gradient-to-br from-pink-500 to-rose-600"
          hint={<>{p.active} active</>} to="/employees" />
        <StatCard label="On leave" value={p.on_leave} icon={<Plane size={20} />} tone="bg-gradient-to-br from-amber-500 to-orange-600"
          hint="Currently marked on leave" to="/employees?status=on_leave" />
        <StatCard label="Joined in 30 days" value={p.joined_30d} icon={<UserPlus size={20} />} tone="bg-gradient-to-br from-teal-500 to-emerald-600"
          hint={<>{p.upcoming} more joining soon</>} />
        <StatCard label="Pending invites" value={p.pending_invites} icon={<Mail size={20} />} tone="bg-gradient-to-br from-violet-500 to-purple-600"
          hint="Haven't set a password yet" />
      </div>
      <div className="grid gap-6 lg:grid-cols-3">
        <Panel title="People by department" action={<ViewAll to="/departments" />}>
          <ul className="space-y-3">
            {p.by_department.map((d) => (
              <li key={d.id}>
                <Link to={`/employees?department=${d.id}`} className="flex items-center gap-3 text-sm hover:opacity-80">
                  <Building2 size={16} className="shrink-0 text-slate-400" />
                  <span className="w-32 truncate text-slate-600">{d.name}</span>
                  <div className="h-2 flex-1 rounded-full bg-slate-100"><div className="h-full rounded-full bg-pink-500" style={{ width: `${(d.count / max) * 100}%` }} /></div>
                  <span className="w-6 text-right font-semibold">{d.count}</span>
                </Link>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Recent joiners" action={<ViewAll to="/employees" />}>
          {p.recent_joiners.length ? <div className="-mx-2">{p.recent_joiners.map((e) => <Person key={e.id} e={e} />)}</div>
            : <p className="py-8 text-center text-sm text-slate-500">No one yet.</p>}
        </Panel>
        <Panel title="Joining soon">
          {p.upcoming_joiners.length ? <div className="-mx-2">{p.upcoming_joiners.map((e) => <Person key={e.id} e={e} upcoming />)}</div>
            : <p className="py-8 text-center text-sm text-slate-500">No upcoming joiners.</p>}
        </Panel>
      </div>
    </div>
  );
}

function MyWeek({ me }: { me: MyStrip }) {
  const { user } = useAuth();
  const target = 40 * 60;
  const pct = Math.min(100, (me.week_minutes / target) * 100);
  const waiting = me.approvals.leave + me.approvals.time;
  const status = { draft: "Not submitted", submitted: "Submitted", approved: "Approved", rejected: "Sent back" }[me.week_status];
  const tiles = [
    user?.permissions.log_time && (
      <Link key="time" to="/time" className="card group flex items-center gap-4 p-4 transition hover:-translate-y-0.5 hover:shadow-lg">
        <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-sky-50 text-sky-600"><Clock size={22} /></span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline justify-between"><span className="text-xl font-bold">{fmtMinutes(me.week_minutes)}</span><span className="text-xs text-slate-500">{status}</span></span>
          <span className="mt-1 block h-1.5 rounded-full bg-slate-100"><span className="block h-full rounded-full bg-sky-500" style={{ width: `${pct}%` }} /></span>
          <span className="mt-1 block text-xs text-slate-500">logged this week · target 40h</span>
        </span>
      </Link>
    ),
    <Link key="leave" to="/leave" className="card flex items-center gap-4 p-4 transition hover:-translate-y-0.5 hover:shadow-lg">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-emerald-50 text-emerald-600"><Palmtree size={22} /></span>
      <span>
        <span className="block text-xl font-bold">{me.leave_left} days</span>
        <span className="block text-xs text-slate-500">paid leave left{me.my_pending_leave ? ` · ${me.my_pending_leave} request pending` : ""}</span>
      </span>
    </Link>,
    (user?.permissions.approve_leave || user?.permissions.approve_time) && (
      <Link key="approve" to={me.approvals.leave ? "/leave?tab=approvals" : "/time?tab=approvals"}
        className={`card flex items-center gap-4 p-4 transition hover:-translate-y-0.5 hover:shadow-lg ${waiting ? "ring-2 ring-amber-300" : ""}`}>
        <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${waiting ? "bg-amber-50 text-amber-600" : "bg-slate-100 text-slate-500"}`}><ClipboardCheck size={22} /></span>
        <span>
          <span className="block text-xl font-bold">{waiting}</span>
          <span className="block text-xs text-slate-500">waiting for you · {me.approvals.leave} leave · {me.approvals.time} timesheets</span>
        </span>
      </Link>
    ),
    <Link key="next" to="/leave?tab=calendar" className="card flex items-center gap-4 p-4 transition hover:-translate-y-0.5 hover:shadow-lg">
      <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-violet-50 text-violet-600"><Plane size={22} /></span>
      <span className="min-w-0">
        <span className="block truncate text-base font-bold">{me.next_leave ? formatDate(me.next_leave.start_date) : "No time off booked"}</span>
        <span className="block truncate text-xs text-slate-500">{me.next_leave ? `Your next ${me.next_leave.type.toLowerCase()}` : "See who's off this month"}</span>
      </span>
    </Link>,
  ].filter(Boolean);
  return <div className={`grid gap-4 sm:grid-cols-2 ${tiles.length >= 4 ? "xl:grid-cols-4" : "xl:grid-cols-3"}`}>{tiles}</div>;
}
