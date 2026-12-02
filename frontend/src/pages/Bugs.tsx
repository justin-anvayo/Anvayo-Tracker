import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { AlertOctagon, BarChart3, Bug as BugIcon, CheckCircle2, Clock, FlaskConical, LayoutDashboard, List, Plus, RotateCcw, Search, Wrench } from "lucide-react";
import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import BugReportView from "../components/BugReport";
import { StatCard } from "../components/cards";
import DatePicker from "../components/DatePicker";
import {
  anyOption, bugStatusOptions, environmentOptions, moduleOptions, peopleOptions, platformOptions, projectOptions, severityOptions,
} from "../components/options";
import Select from "../components/Select";
import { Avatar, BugStatusChip, DueDate, EmptyState, PageHeader, PriorityIcon, SeverityChip, Skeleton } from "../components/ui";
import { BUG_OPEN } from "../lib/meta";
import { usePeople, useProjects } from "../lib/queries";
import { addDaysISO, todayISO } from "../lib/time";
import type { BugCard, BugDashboard, Issue, Page } from "../types";
import { formatDate, timeAgo } from "../util";
import { TabDef, Tabs } from "./TimeTracking";
import { WorkSwitch } from "../components/WorkSwitch";
import { Pager, usePageSize } from "../components/Pager";

/**
 * QA and bug management: a dashboard for QA (what to test) or developers (what to fix),
 * the full bug list with QA filters, and bug reports.
 */
export default function Bugs() {
  const { user } = useAuth();
  const perms = user?.permissions;
  const [params, setParams] = useSearchParams();
  // The personal dashboard is for people who fix or test bugs; read-only roles go straight to the list.
  const hasDashboard = !!(perms?.work_on_issues || perms?.see_all_projects);
  const canReport = !!perms?.reports.includes("bugs");
  const requested = params.get("tab") ?? (hasDashboard ? "dashboard" : "list");
  const tab = requested === "dashboard" && !hasDashboard ? "list" : requested;
  const tabs: TabDef[] = [
    ...(hasDashboard ? [{ key: "dashboard", label: "My dashboard", icon: <LayoutDashboard size={16} /> }] : []),
    { key: "list", label: "All bugs", icon: <List size={16} /> },
    ...(canReport ? [{ key: "reports", label: "Reports", icon: <BarChart3 size={16} /> }] : []),
  ];

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader title="Tasks & bugs" subtitle="Bugs: report, fix, test and close, with evidence and a clear owner at every step."
        actions={perms?.work_on_issues && <Link to="/bugs/new" className="btn-primary"><Plus size={16} /> Report bug</Link>} />
      <WorkSwitch active="bugs" />
      <Tabs tabs={tabs} active={tab} onChange={(k) => setParams({ tab: k }, { replace: true })} />
      {tab === "dashboard" && hasDashboard && <Dashboard />}
      {tab === "list" && <BugList />}
      {tab === "reports" && canReport && <Reports />}
    </div>
  );
}

// ---------------------------------------------------------------- dashboard

function Dashboard() {
  const { user } = useAuth();
  const isQa = !!user?.permissions.verify_bugs;
  const [as, setAs] = useState<"qa" | "developer">(isQa ? "qa" : "developer");
  const { data } = useQuery({ queryKey: ["bugs", "dashboard", as], queryFn: () => api<BugDashboard>(`/api/bugs/dashboard/?as=${as}`) });
  const c = data?.counts ?? {};
  const team = data?.team;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex rounded-lg bg-slate-100 p-1">
          {([["qa", "QA view", FlaskConical], ["developer", "Developer view", Wrench]] as const).map(([k, label, Icon]) => (
            <button key={k} onClick={() => setAs(k)}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${as === k ? "bg-surface text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
              <Icon size={15} /> {label}
            </button>
          ))}
        </div>
        {team && (
          <p className="text-sm text-slate-500">
            Across your projects: <b className="text-slate-800">{team.open}</b> open ·{" "}
            <Link to="/bugs?tab=list&severity=critical&open=1" className={team.critical_open ? "font-semibold text-red-600 hover:underline" : ""}>{team.critical_open} critical</Link> ·{" "}
            <Link to="/bugs?tab=list&overdue=1" className={team.overdue ? "font-semibold text-red-600 hover:underline" : ""}>{team.overdue} overdue</Link> ·{" "}
            {team.closed_this_month} closed this month
          </p>
        )}
      </div>

      {as === "qa" ? (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="Ready for me to test" value={c.to_test ?? undefined} icon={<FlaskConical size={20} />} tone="bg-gradient-to-br from-violet-500 to-fuchsia-600"
              hint={c.unowned_ready ? `+${c.unowned_ready} unclaimed` : "Fixed and waiting for QA"} to="/bugs?tab=list&state=fixed&mine=1" />
            <StatCard label="Testing now" value={c.testing ?? undefined} icon={<Clock size={20} />} tone="bg-gradient-to-br from-sky-500 to-blue-600"
              hint="Under QA testing" to="/bugs?tab=list&state=under_qa&mine=1" />
            <StatCard label="I reported, still open" value={c.reported_open ?? undefined} icon={<BugIcon size={20} />} tone="bg-gradient-to-br from-rose-500 to-red-600"
              hint={`${c.reopened_by_me ?? 0} reopened by me this month`} to={`/bugs?tab=list&reporter=${user?.id}&open=1`} />
            <StatCard label="Verified this month" value={c.verified_this_month ?? undefined} icon={<CheckCircle2 size={20} />} tone="bg-gradient-to-br from-emerald-500 to-teal-600"
              hint="Closed by me" />
          </div>
          <div className="grid gap-6 lg:grid-cols-2">
            <CardList title="Waiting for my testing" bugs={data?.lists.to_test} empty="Nothing to test. Nice." />
            <CardList title="Fixed, nobody testing yet" bugs={data?.lists.unowned_ready} empty="Every fixed bug has a QA owner." />
            <CardList title="Critical and open" bugs={data?.lists.critical} empty="No critical bugs open." tone="red" />
            <CardList title="Reported by me, with developers" bugs={data?.lists.reported_open} empty="None." />
          </div>
        </>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <StatCard label="To start" value={c.to_start ?? undefined} icon={<BugIcon size={20} />} tone="bg-gradient-to-br from-rose-500 to-red-600"
              hint={c.reopened ? <span className="font-medium text-orange-600">{c.reopened} reopened by QA</span> : "Assigned to me"} to={`/bugs?tab=list&assignee=${user?.id}&state=open,assigned,reopened`} />
            <StatCard label="In progress" value={c.in_progress ?? undefined} icon={<Wrench size={20} />} tone="bg-gradient-to-br from-sky-500 to-blue-600"
              hint={c.critical ? <span className="font-medium text-red-600">{c.critical} critical</span> : "Being fixed"} to={`/bugs?tab=list&assignee=${user?.id}&state=in_progress`} />
            <StatCard label="With QA" value={c.with_qa ?? undefined} icon={<FlaskConical size={20} />} tone="bg-gradient-to-br from-violet-500 to-fuchsia-600"
              hint="Fixed, waiting to be verified" to={`/bugs?tab=list&assignee=${user?.id}&state=fixed,under_qa`} />
            <StatCard label="Fixed this month" value={c.fixed_this_month ?? undefined} icon={<CheckCircle2 size={20} />} tone="bg-gradient-to-br from-emerald-500 to-teal-600"
              hint={c.avg_fix_days != null ? `${c.avg_fix_days} days on average` : "No fixes yet"} />
          </div>
          {!!c.overdue && <p className="flex items-center gap-2 rounded-xl bg-red-50 px-4 py-2.5 text-sm font-medium text-red-700 ring-1 ring-red-200"><AlertOctagon size={16} /> {c.overdue} of your bugs are past their due date.</p>}
          <div className="grid gap-6 lg:grid-cols-3">
            <CardList title="To start" bugs={data?.lists.to_start} empty="Nothing new on your plate." />
            <CardList title="In progress" bugs={data?.lists.in_progress} empty="Nothing in progress." />
            <CardList title="With QA" bugs={data?.lists.with_qa} empty="Nothing waiting on QA." />
          </div>
        </>
      )}
    </div>
  );
}

function CardList({ title, bugs, empty, tone }: { title: string; bugs?: BugCard[]; empty: string; tone?: "red" }) {
  return (
    <section className="card overflow-hidden">
      <h3 className={`border-b border-slate-100 px-4 py-3 text-sm font-semibold ${tone === "red" ? "text-red-700" : ""}`}>{title}</h3>
      {!bugs && <div className="space-y-2 p-4">{[0, 1].map((i) => <Skeleton key={i} className="h-12" />)}</div>}
      {bugs?.length === 0 && <p className="px-4 py-8 text-center text-sm text-slate-400">{empty}</p>}
      <ul className="divide-y divide-slate-100">
        {bugs?.map((b) => (
          <li key={b.id}>
            <Link to={`/issues/${b.id}`} className={`flex items-center gap-3 px-4 py-2.5 transition hover:bg-slate-50 ${b.is_overdue ? "bg-red-50/40" : ""}`}>
              <span className="w-16 shrink-0 text-xs font-semibold text-slate-500">{b.code}</span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-medium text-slate-800">{b.title}</span>
                <span className="flex items-center gap-1.5 text-[11px] text-slate-500">
                  <span className="h-1.5 w-1.5 rounded-full" style={{ background: b.project_color }} />{b.project_key}{b.module && ` · ${b.module}`}
                  {b.due_date && <> · <DueDate due={b.due_date} status={b.is_overdue ? "todo" : "in_progress"} /></>}
                  {b.reopen_count > 0 && <span className="font-semibold text-orange-600">· reopened {b.reopen_count}×</span>}
                </span>
              </span>
              <SeverityChip severity={b.severity} />
              <Avatar user={b.assignee} size={22} />
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------------------------------------------------------------- list

const LIST_KEYS = ["project", "module", "state", "severity", "environment", "platform", "assignee", "qa", "reporter", "open", "overdue", "reopened", "mine", "search", "key"] as const;

function BugList() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(params.get("search") ?? params.get("key") ?? "");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize();
  const { data: projects } = useProjects();
  const { data: people } = usePeople();
  const project = projects?.find((p) => String(p.id) === params.get("project"));
  useEffect(() => setPage(1), [params]);

  const set = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };
  const q = new URLSearchParams({ page: String(page), page_size: String(pageSize), ordering: params.get("ordering") ?? "-severity_rank" });
  LIST_KEYS.forEach((k) => params.get(k) && q.set(k, params.get(k)!));
  const { data, isLoading } = useQuery({ queryKey: ["bugs", "list", q.toString()], placeholderData: keepPreviousData, queryFn: () => api<Page<Issue>>(`/api/bugs/?${q}`) });
  useEffect(() => {
    if (params.get("key") && data?.count === 1) navigate(`/issues/${data.results[0].id}`, { replace: true });
  }, [data, params, navigate]);

  const toggle = (k: string) => set({ [k]: params.get(k) ? "" : "1" });
  const active = LIST_KEYS.filter((k) => params.get(k));
  const count = data?.count ?? 0;

  return (
    <>
      <div className="card mb-4 p-3">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
          <form className="relative sm:col-span-2" onSubmit={(e) => {
            e.preventDefault();
            const t = search.trim();
            if (/^(bug-?\d+|[a-z][a-z0-9]*-\d+)$/i.test(t)) set({ key: t, search: "" }); else set({ search: t, key: "" });
          }}>
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Search, or a Bug ID like BUG-004" value={search} onChange={(e) => setSearch(e.target.value)} />
          </form>
          <Select aria-label="Project" value={params.get("project") ?? ""} onChange={(v) => set({ project: v, module: "" })} searchable
            options={[anyOption("All projects"), ...projectOptions(projects)]} />
          <Select aria-label="Module" value={params.get("module") ?? ""} onChange={(v) => set({ module: v })} disabled={!project?.modules.length}
            options={[anyOption(project ? "Any module" : "Pick a project for modules"), ...moduleOptions(project?.modules)]} />
          <Select aria-label="Severity" value={params.get("severity") ?? ""} onChange={(v) => set({ severity: v })}
            options={[anyOption("Any severity"), ...severityOptions()]} />
          <Select aria-label="Status" value={params.get("state") ?? ""} onChange={(v) => set({ state: v })}
            options={[anyOption("Any status"), { value: BUG_OPEN.join(","), label: "Open (any open state)" }, ...bugStatusOptions()]} />
          <Select aria-label="Developer" value={params.get("assignee") ?? ""} onChange={(v) => set({ assignee: v })} searchable
            options={[anyOption("Any developer"), ...peopleOptions(people)]} />
          <Select aria-label="QA engineer" value={params.get("qa") ?? ""} onChange={(v) => set({ qa: v })} searchable
            options={[anyOption("Any QA engineer"), ...peopleOptions(people)]} />
          <Select aria-label="Environment" value={params.get("environment") ?? ""} onChange={(v) => set({ environment: v })}
            options={[anyOption("Any environment"), ...environmentOptions()]} />
          <Select aria-label="Platform" value={params.get("platform") ?? ""} onChange={(v) => set({ platform: v })}
            options={[anyOption("Any platform"), ...platformOptions()]} />
          <div className="flex flex-wrap items-center gap-2 sm:col-span-2">
            {([["open", "Open"], ["mine", "Mine"], ["overdue", "Overdue"], ["reopened", "Reopened"]] as const).map(([k, label]) => (
              <button key={k} onClick={() => toggle(k)}
                className={`chip cursor-pointer py-1 ${params.get(k) ? (k === "overdue" ? "bg-red-600 text-white" : "bg-brand-600 text-white") : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
                {k === "reopened" && <RotateCcw size={11} />}{label}
              </button>
            ))}
            {active.length > 0 && <button className="ml-auto text-sm font-medium text-slate-500 hover:text-slate-800" onClick={() => { setSearch(""); setParams({ tab: "list" }, { replace: true }); }}>Clear</button>}
          </div>
        </div>
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="border-b border-slate-100 bg-slate-50/60">
              <tr>
                <th className="th">Bug ID</th><th className="th">Title</th><th className="th">Severity</th><th className="th">P</th><th className="th">Status</th>
                <th className="th">Developer</th><th className="th">QA</th><th className="th">Where</th><th className="th">Due</th><th className="th">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {isLoading && [0, 1, 2, 3].map((i) => <tr key={i}><td colSpan={10} className="td"><Skeleton className="h-6" /></td></tr>)}
              {data?.results.map((b) => (
                <tr key={b.id} onClick={() => navigate(`/issues/${b.id}`)} className={`cursor-pointer transition hover:bg-brand-50/40 ${b.is_overdue ? "bg-red-50/40" : ""}`}>
                  <td className="td whitespace-nowrap text-xs font-semibold text-slate-500">
                    <span className="mr-1.5 inline-block h-2 w-2 rounded-full" style={{ background: b.project_color }} />{b.bug?.code}
                  </td>
                  <td className="td min-w-64 max-w-md">
                    <Link to={`/issues/${b.id}`} onClick={(e) => e.stopPropagation()} className="font-medium text-slate-900 hover:text-brand-700">{b.title}</Link>
                    <p className="text-[11px] text-slate-400">{b.project_key}{b.module_name && ` · ${b.module_name}`}{b.bug && b.bug.reopen_count > 0 && <span className="font-semibold text-orange-600"> · reopened {b.bug.reopen_count}×</span>}</p>
                  </td>
                  <td className="td">{b.bug && <SeverityChip severity={b.bug.severity} />}</td>
                  <td className="td"><PriorityIcon priority={b.priority} /></td>
                  <td className="td">{b.bug && <BugStatusChip status={b.bug.status} short />}</td>
                  <td className="td"><Person user={b.assignee_detail} /></td>
                  <td className="td"><Person user={b.bug?.qa_owner_detail ?? null} fallback="Anyone" /></td>
                  <td className="td whitespace-nowrap text-xs capitalize text-slate-500">{b.bug?.environment} · {b.bug?.platform === "ios" ? "iOS" : b.bug?.platform}</td>
                  <td className="td whitespace-nowrap text-xs"><DueDate due={b.due_date} status={b.status} /></td>
                  <td className="td whitespace-nowrap text-xs text-slate-500">{timeAgo(b.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data?.results.length === 0 && <EmptyState icon={<BugIcon size={26} />} title="No bugs match" text="Try removing a filter." />}
        <Pager page={page} size={pageSize} count={count} noun="bugs"
          onPage={setPage} onSize={(n) => { setPageSize(n); setPage(1); }} />
      </div>
    </>
  );
}

function Person({ user, fallback = "Unassigned" }: { user: Issue["assignee_detail"]; fallback?: string }) {
  return user ? <span className="flex items-center gap-2 whitespace-nowrap"><Avatar user={user} size={22} />{user.full_name}</span>
    : <span className="text-slate-400">{fallback}</span>;
}

// ---------------------------------------------------------------- reports

function Reports() {
  const { data: projects } = useProjects();
  const [from, setFrom] = useState(addDaysISO(todayISO(), -89));
  const [to, setTo] = useState(todayISO());
  const [project, setProject] = useState("");
  return (
    <>
      <div className="card mb-6 flex flex-wrap items-end gap-3 p-3">
        <div className="w-44"><DatePicker aria-label="From" value={from} onChange={(v) => v && setFrom(v)} clearable={false} max={to} /></div>
        <div className="w-44"><DatePicker aria-label="To" value={to} onChange={(v) => v && setTo(v)} clearable={false} min={from} max={todayISO()} /></div>
        <div className="w-56"><Select aria-label="Project" value={project} onChange={setProject} options={[anyOption("All projects"), ...projectOptions(projects)]} /></div>
        <span className="ml-auto self-center text-xs text-slate-400">{formatDate(from)} – {formatDate(to)}</span>
      </div>
      <BugReportView q={`from=${from}&to=${to}${project ? `&project=${project}` : ""}`} />
    </>
  );
}
