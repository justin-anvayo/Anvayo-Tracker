import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { CalendarDays, Gauge, LayoutGrid, List, ListTodo, Plus, Search, User, Users, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api } from "../api";
import { useAuth } from "../auth";
import CreateIssueModal from "../components/CreateIssueModal";
import { IssueBoard, IssueCalendar, IssueTable, monthRange } from "../components/issues";
import { anyOption, moduleOptions, peopleOptions, priorityOptions, projectOptions, statusOptions, typeOptions } from "../components/options";
import Select from "../components/Select";
import { Pager, usePageSize } from "../components/Pager";
import { EmptyState, PageHeader } from "../components/ui";
import { WorkSwitch } from "../components/WorkSwitch";
import { OPEN_STATUSES, STATUS_ORDER } from "../lib/meta";
import { usePeople, useProjects } from "../lib/queries";
import type { Issue, IssueStatus, Page } from "../types";

/**
 * The Tasks tab of "Tasks & bugs": planned work (tasks, stories, epics) three ways (list, board, calendar) and
 * three scopes: My tasks (assigned or collaborating), Team (people I lead) and All. Bugs live in the Bugs tab.
 * Filters live in the URL so views can be shared and bookmarked.
 */
const FILTER_KEYS = ["project", "module", "status", "type", "priority", "assignee", "overdue", "blocked", "search", "key"] as const;
type View = "list" | "board" | "calendar";
type Scope = "mine" | "team" | "all";
const TASK_TYPES = "task,story,epic";

export default function Issues() {
  const [params] = useSearchParams();
  // Old links like /issues?type=bug belong to the Bugs tab now.
  if (params.get("type") === "bug") {
    const open = params.get("status") === "open" ? "&open=1" : "";
    return <Navigate to={`/bugs?tab=list${open}`} replace />;
  }
  return <Tasks />;
}

function Tasks() {
  const { user } = useAuth();
  const perms = user?.permissions;
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [creating, setCreating] = useState<IssueStatus | null>(null);
  const [search, setSearch] = useState(params.get("search") ?? "");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = usePageSize();
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const { data: projects } = useProjects();
  const { data: people } = usePeople();

  const hasTeam = !!(perms?.view_workload || perms?.has_reports);
  const scope: Scope = params.get("mine") === "1" ? "mine" : ((params.get("scope") as Scope) || "all");
  const view: View = (params.get("view") as View) || "list";
  const ordering = params.get("ordering") ?? "";
  const projectId = params.get("project");
  const project = projects?.find((p) => String(p.id) === projectId);
  const projectMap = useMemo(() => new Map(projects?.map((p) => [p.id, p])), [projects]);

  useEffect(() => setSearch(params.get("search") ?? ""), [params]);
  useEffect(() => setPage(1), [params]);

  const set = (changes: Record<string, string>) => {
    const next = new URLSearchParams(params);
    Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    setParams(next, { replace: true });
  };
  const setScope = (s: Scope) => set({ scope: s === "all" ? "" : s, mine: "" });

  const query = new URLSearchParams();
  for (const k of FILTER_KEYS) {
    const v = params.get(k);
    if (!v) continue;
    if (k === "status" && v === "open") query.set("open", "1");
    else if (k === "status" && v.includes(",")) query.set("status__in", v);
    else query.set(k, v);
  }
  if (project === undefined) query.delete("module");
  // Bugs are in their own tab. A key jump (WEB-12) still finds anything, bugs included.
  if (!params.get("type") && !params.get("key")) query.set("type__in", TASK_TYPES);
  if (scope === "mine") query.set("mine", "1");
  if (scope === "team") query.set("team", "1");
  if (view === "list") {
    query.set("page", String(page));
    query.set("page_size", String(pageSize));
    if (ordering) query.set("ordering", ordering);
  } else if (view === "board") {
    query.set("page_size", "500");
    query.set("hide_old_closed", "1");
  } else {
    const { from, to } = monthRange(month);
    query.set("due_date__gte", from);
    query.set("due_date__lte", to);
    query.set("page_size", "500");
  }
  const { data, isLoading: listLoading } = useQuery({
    queryKey: ["issues", "list", query.toString()], enabled: view === "list", placeholderData: keepPreviousData,
    queryFn: () => api<Page<Issue>>(`/api/issues/?${query}`),
  });
  // Board and calendar work on a plain array, which they update optimistically.
  const arrayKey = ["issues", view, query.toString()];
  const { data: rows, isLoading: rowsLoading } = useQuery({
    queryKey: arrayKey, enabled: view !== "list",
    queryFn: () => api<Page<Issue>>(`/api/issues/?${query}`).then((p) => p.results),
  });
  const isLoading = view === "list" ? listLoading : rowsLoading;
  useEffect(() => {
    if (params.get("key") && data?.count === 1) navigate(`/issues/${data.results[0].id}`, { replace: true });
  }, [data, params, navigate]);

  const active = FILTER_KEYS.filter((k) => params.get(k));
  const columns: IssueStatus[] = project ? project.workflow.statuses : STATUS_ORDER;
  const boardColumns = params.get("status") === "open" ? columns.filter((s) => OPEN_STATUSES.includes(s)) : columns;
  const count = (view === "list" ? data?.count : rows?.length) ?? 0;
  const loaded = view === "list" ? !!data : !!rows;
  const defaultStatus: IssueStatus = project ? (project.workflow.statuses.includes("todo") ? "todo" : project.workflow.statuses[0]) : "todo";

  const scopes: { key: Scope; label: string; icon: typeof User; show: boolean }[] = [
    { key: "mine", label: "My tasks", icon: User, show: !!perms?.work_on_issues },
    { key: "team", label: "Team", icon: Users, show: hasTeam },
    { key: "all", label: perms?.see_all_projects ? "All tasks" : "My projects", icon: ListTodo, show: true },
  ];

  return (
    <div className="mx-auto max-w-[1600px]">
      <PageHeader title="Tasks & bugs"
        subtitle={<>Tasks, stories and epics{loaded ? <> · <b className="font-semibold text-slate-700">{count}</b> {scope === "mine" ? "on your plate" : scope === "team" ? "for your team" : "in total"}{view === "calendar" ? " due this month" : ""}</> : null}</>}
        actions={
          <>
            {perms?.view_workload && <Link to="/workload" className="btn-secondary"><Gauge size={16} /> Workload</Link>}
            {perms?.work_on_issues && <button className="btn-primary" onClick={() => setCreating(defaultStatus)}><Plus size={16} /> Create task</button>}
          </>
        } />
      <WorkSwitch active="tasks" />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1 rounded-xl bg-slate-100 p-1">
          {scopes.filter((s) => s.show).map((s) => (
            <button key={s.key} onClick={() => setScope(s.key)}
              className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-semibold transition ${scope === s.key ? "bg-surface text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
              <s.icon size={15} /> {s.label}
            </button>
          ))}
        </div>
        <div className="flex rounded-lg bg-slate-100 p-1">
          {([["list", List, "List"], ["board", LayoutGrid, "Board"], ["calendar", CalendarDays, "Calendar"]] as const).map(([v, Icon, label]) => (
            <button key={v} onClick={() => set({ view: v === "list" ? "" : v })}
              className={`flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition ${view === v ? "bg-surface text-slate-900 shadow-sm" : "text-slate-500 hover:text-slate-800"}`}>
              <Icon size={15} /> {label}
            </button>
          ))}
        </div>
      </div>

      <div className="card mb-4 p-3">
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
          <form className="relative sm:col-span-2" onSubmit={(e) => { e.preventDefault(); set({ search: search.trim() }); }}>
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Search, or jump to WEB-12 / BUG-004" value={search}
              onChange={(e) => setSearch(e.target.value)}
              onBlur={() => {
                const t = search.trim();
                if (/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(t)) set({ key: t, search: "" }); else set({ search: t });
              }} />
          </form>
          <Select aria-label="Project" value={projectId ?? ""} onChange={(v) => set({ project: v, module: "" })} searchable
            options={[anyOption("All projects"), ...projectOptions(projects)]} />
          {project?.modules.length ? (
            <Select aria-label="Module" value={params.get("module") ?? ""} onChange={(v) => set({ module: v })}
              options={[anyOption("Any module"), ...moduleOptions(project.modules)]} />
          ) : (
            <Select aria-label="Type" value={params.get("type") ?? ""} onChange={(v) => set({ type: v })}
              options={[anyOption("Any type"), ...typeOptions(false)]} />
          )}
          <Select aria-label="Status" value={params.get("status") ?? ""} onChange={(v) => set({ status: v })}
            options={[anyOption("Any status"), { value: "open", label: "Open (not finished)", icon: <span className="h-2.5 w-2.5 rounded-full bg-gradient-to-br from-slate-400 via-blue-500 to-red-500" /> }, ...statusOptions(columns)]} />
          <Select aria-label="Assignee" value={params.get("assignee") ?? ""} onChange={(v) => set({ assignee: v })} searchable
            options={[anyOption("Any assignee"), ...peopleOptions(people)]} />
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <Chip on={!!params.get("overdue")} tone="red" onClick={() => set({ overdue: params.get("overdue") ? "" : "1" })}>Overdue</Chip>
          <Chip on={!!params.get("blocked")} tone="red" onClick={() => set({ blocked: params.get("blocked") ? "" : "1" })}>Blocked</Chip>
          <Chip on={params.get("priority") === "4"} onClick={() => set({ priority: params.get("priority") === "4" ? "" : "4" })}>High priority</Chip>
          {project?.modules.length ? (
            <div className="w-40"><Select aria-label="Type" value={params.get("type") ?? ""} onChange={(v) => set({ type: v })}
              options={[anyOption("Any type"), ...typeOptions(false)]} /></div>
          ) : null}
          <div className="w-40"><Select aria-label="Priority" value={params.get("priority") ?? ""} onChange={(v) => set({ priority: v })}
            options={[anyOption("Any priority"), ...priorityOptions()]} /></div>
          {params.get("key") && <span className="chip bg-slate-100 py-1 text-slate-600">Key: {params.get("key")} <button onClick={() => set({ key: "" })} aria-label="Clear key"><X size={12} /></button></span>}
          {active.length > 0 && (
            <button className="ml-auto text-sm font-medium text-slate-500 hover:text-slate-800"
              onClick={() => set(Object.fromEntries(FILTER_KEYS.map((k) => [k, ""])))}>Clear filters</button>
          )}
        </div>
      </div>

      {view === "list" && (
        <div className="card overflow-hidden">
          <IssueTable issues={data?.results} loading={isLoading} ordering={ordering} onSort={(o) => set({ ordering: o })}
            empty={<EmptyState icon={<ListTodo size={26} />} title="No tasks match"
              text={scope === "team" ? "Nothing assigned to the people you lead matches these filters." : "Try removing a filter, or create a new task."} />} />
          <Pager page={page} size={pageSize} count={view === "list" ? data?.count ?? 0 : 0} noun="tasks"
            onPage={setPage} onSize={(n) => { setPageSize(n); setPage(1); }} />
        </div>
      )}
      {view === "board" && (
        <>
          {!project && <p className="mb-3 text-xs text-slate-500">Showing every status. Pick a project to see its own workflow and columns. Finished work drops off after two weeks.</p>}
          <IssueBoard issues={rows} loading={isLoading} statuses={boardColumns} projects={projectMap} queryKey={arrayKey}
            canCreate={!!perms?.work_on_issues} onCreate={setCreating} />
        </>
      )}
      {view === "calendar" && <IssueCalendar month={month} onMonth={setMonth} issues={rows} queryKey={arrayKey} />}

      <CreateIssueModal open={creating !== null} onClose={() => setCreating(null)} status={creating ?? undefined}
        projectId={projectId ? Number(projectId) : undefined} />
    </div>
  );
}

function Chip({ on, onClick, tone = "brand", children }: { on: boolean; onClick: () => void; tone?: "brand" | "red"; children: React.ReactNode }) {
  const onCls = tone === "red" ? "bg-red-600 text-white" : "bg-brand-600 text-white";
  return <button onClick={onClick} className={`chip cursor-pointer py-1 ${on ? onCls : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>{children}</button>;
}
