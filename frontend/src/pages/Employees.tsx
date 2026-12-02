import { useQuery } from "@tanstack/react-query";
import {
  ArrowDown, ArrowUp, ArrowUpDown, Building2, Cake, Clock, Download, LayoutGrid, List, Mail,
  Plane, Search, UserMinus, UserPlus, Users, UserX, X,
} from "lucide-react";
import { ReactNode, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api, download } from "../api";
import { useAuth } from "../auth";
import { Panel, StatCard } from "../components/cards";
import { EmpStatusChip, empStatusOptions } from "../components/employee";
import { anyOption, departmentOptions } from "../components/options";
import { Pager, usePageSize } from "../components/Pager";
import { RoleBadge } from "../components/RoleBadge";
import Select from "../components/Select";
import { Avatar, EmptyState, PageHeader, Skeleton } from "../components/ui";
import { Department, Employee, EMPLOYMENT_TYPES, EmployeeOverview, Page, PersonCard, ROLES } from "../types";
import { formatDate } from "../util";
import { Tabs } from "./TimeTracking";

// Filter keys kept in the URL, so overview cards and other pages can link straight to a filtered list.
const FILTERS = ["search", "department", "status", "role", "employment_type", "no_manager", "manager"] as const;

export default function Employees() {
  const { user } = useAuth();
  const hr = !!user?.permissions.manage_employees;
  const [params, setParams] = useSearchParams();
  const view = hr && params.get("view") === "overview" ? "overview" : "directory";

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title="Employees" subtitle={hr ? "Directory, headcount and lifecycle" : "Team directory"}
        actions={hr && <Link to="/employees/new" className="btn-primary"><UserPlus size={16} /> Register employee</Link>} />
      {hr && (
        <Tabs active={view} onChange={(k) => setParams(k === "overview" ? { view: "overview" } : {}, { replace: true })}
          tabs={[{ key: "directory", label: "Directory", icon: <List size={16} /> }, { key: "overview", label: "Overview", icon: <LayoutGrid size={16} /> }]} />
      )}
      {view === "overview" ? <Overview /> : <Directory hr={hr} />}
    </div>
  );
}

/* ---------------------------------------------------------------- directory */

function Directory({ hr }: { hr: boolean }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const get = (k: string) => params.get(k) ?? "";
  const status = params.get("status") ?? "current";
  const ordering = get("ordering") || "user__first_name";
  const page = Number(get("page") || 1);
  const [pageSize, setPageSize] = usePageSize();
  const [search, setSearch] = useState(get("search"));
  const [exporting, setExporting] = useState(false);

  const update = (changes: Record<string, string>, keepPage = false) => {
    const next = new URLSearchParams(params);
    Object.entries(changes).forEach(([k, v]) => (v ? next.set(k, v) : next.delete(k)));
    if (!keepPage) next.delete("page");
    setParams(next, { replace: true });
  };

  // Debounce typing into the URL.
  useEffect(() => {
    const t = setTimeout(() => search !== get("search") && update({ search }), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search]);

  const query = new URLSearchParams({ ordering });
  FILTERS.forEach((k) => get(k) && query.set(k, get(k)));
  if (status !== "all") query.set("status", status);
  const listQuery = new URLSearchParams(query);
  listQuery.set("page", String(page));
  listQuery.set("page_size", String(pageSize));

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["employees", listQuery.toString()],
    queryFn: () => api<Page<Employee>>(`/api/employees/?${listQuery}`),
    placeholderData: (prev) => prev,
  });
  const { data: departments } = useQuery({ queryKey: ["departments"], queryFn: () => api<Department[]>("/api/departments/") });
  const { data: manager } = useQuery({
    queryKey: ["employee", get("manager")],
    queryFn: () => api<Employee>(`/api/employees/${get("manager")}/`),
    enabled: !!get("manager"),
  });

  const statusChoices = [
    { value: "current", label: "Current employees", icon: <Users size={16} className="text-slate-400" /> },
    ...empStatusOptions().filter((o) => hr || o.value !== "resigned"),
    ...(hr ? [{ value: "all", label: "Everyone, including former", icon: <Users size={16} className="text-slate-400" /> }] : []),
  ];
  const activeFilters = FILTERS.filter((k) => k !== "search" && get(k)).length + (status !== "current" ? 1 : 0);

  const exportCsv = async () => {
    setExporting(true);
    try {
      await download(`/api/employees/export/?${query}`, "employees.csv");
    } catch (err) {
      toast.error((err as Error).message);
    } finally {
      setExporting(false);
    }
  };

  const Th = ({ label, field, className = "" }: { label: string; field?: string; className?: string }) => {
    if (!field) return <th className={`th ${className}`}>{label}</th>;
    const dir = ordering === field ? "asc" : ordering === `-${field}` ? "desc" : null;
    const Icon = dir === "asc" ? ArrowUp : dir === "desc" ? ArrowDown : ArrowUpDown;
    return (
      <th className={`th ${className}`} aria-sort={dir === "asc" ? "ascending" : dir === "desc" ? "descending" : "none"}>
        <button className={`inline-flex items-center gap-1 uppercase hover:text-slate-900 ${dir ? "text-slate-900" : ""}`}
          onClick={() => update({ ordering: dir === "asc" ? `-${field}` : field })}>
          {label}<Icon size={12} className={dir ? "" : "opacity-40"} />
        </button>
      </th>
    );
  };

  return (
    <>
      <div className="card mb-4 space-y-2 p-3">
        <div className="flex flex-wrap gap-2">
          <div className="relative min-w-[220px] flex-1">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input className="input pl-9" placeholder="Search name, ID, email, designation, skill" value={search}
              onChange={(e) => setSearch(e.target.value)} aria-label="Search employees" />
          </div>
          {hr && (
            <button className="btn-secondary" onClick={exportCsv} disabled={exporting || !data?.count} title="Download the filtered list as CSV">
              <Download size={16} /> {exporting ? "Exporting…" : "Export CSV"}
            </button>
          )}
        </div>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          <Select aria-label="Department" value={get("department")} onChange={(v) => update({ department: v })}
            options={[anyOption("All departments"), ...departmentOptions(departments)]} />
          <Select aria-label="Status" value={status} onChange={(v) => update({ status: v === "current" ? "" : v })} options={statusChoices} />
          <Select aria-label="Role" value={get("role")} onChange={(v) => update({ role: v })}
            options={[anyOption("All roles"), ...ROLES.map((r) => ({ value: r.value, label: r.label, icon: <RoleBadge role={r.value} dot /> }))]} />
          <Select aria-label="Employment type" value={get("employment_type")} onChange={(v) => update({ employment_type: v })}
            options={[anyOption("All types"), ...EMPLOYMENT_TYPES.map((t) => ({ value: t.value, label: t.label }))]} />
        </div>
        {(hr || activeFilters > 0) && (
          <div className="flex flex-wrap items-center gap-2 text-sm">
            {hr && (
              <button onClick={() => update({ no_manager: get("no_manager") ? "" : "true" })}
                className={`chip cursor-pointer py-1 ${get("no_manager") ? "bg-brand-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
                <UserX size={13} /> No reporting manager
              </button>
            )}
            {get("manager") && (
              <span className="chip bg-brand-50 py-1 text-brand-700">
                Reports to {manager?.full_name ?? "…"}
                <button aria-label="Clear manager filter" onClick={() => update({ manager: "" })}><X size={13} /></button>
              </span>
            )}
            {activeFilters > 0 && (
              <button className="ml-auto text-sm font-medium text-slate-500 hover:text-slate-800"
                onClick={() => { setSearch(""); setParams({}, { replace: true }); }}>Clear filters</button>
            )}
          </div>
        )}
      </div>

      <div className={`card overflow-x-auto transition-opacity ${isFetching && !isLoading ? "opacity-70" : ""}`}>
        <table className="w-full text-sm">
          <thead className="border-b border-slate-100 bg-slate-50/60">
            <tr>
              <Th label="Employee" field="user__first_name" />
              <Th label="ID" field="emp_code" />
              <Th label="Department" field="department__name" />
              <Th label="Designation" field="designation" />
              <Th label="Manager" />
              <Th label="Type" />
              <Th label="Joined" field="join_date" />
              <Th label="Status" field="status" />
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {isLoading && [0, 1, 2, 3].map((i) => <tr key={i}><td colSpan={8} className="td"><Skeleton className="h-8" /></td></tr>)}
            {data?.results.map((e) => (
              <tr key={e.id} className="cursor-pointer transition hover:bg-brand-50/40" onClick={() => navigate(`/employees/${e.id}`)}>
                <td className="px-4 py-3">
                  <div className="flex items-center gap-3">
                    <Avatar name={e.full_name} photo={e.photo} size={36} />
                    <div className="min-w-0">
                      <Link to={`/employees/${e.id}`} className="font-semibold text-slate-900 hover:text-brand-700" onClick={(ev) => ev.stopPropagation()}>{e.full_name}</Link>
                      <div className="truncate text-xs text-slate-500">{e.email}</div>
                    </div>
                  </div>
                </td>
                <td className="px-4 py-3 font-mono text-xs text-slate-500">{e.emp_code}</td>
                <td className="px-4 py-3">{e.department_name}</td>
                <td className="px-4 py-3">{e.designation}</td>
                <td className="px-4 py-3">{e.manager_name ?? <span className="text-slate-400">—</span>}</td>
                <td className="px-4 py-3 whitespace-nowrap text-slate-600">{e.employment_type_display}</td>
                <td className="px-4 py-3 whitespace-nowrap">{formatDate(e.join_date)}</td>
                <td className="px-4 py-3"><EmpStatusChip status={e.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
        {data?.results.length === 0 && <EmptyState icon={<Users size={26} />} title="No employees found" text="Try a different search or filter." />}
        <Pager page={page} size={pageSize} count={data?.count ?? 0} noun="employees"
          onPage={(p) => update({ page: p === 1 ? "" : String(p) }, true)} onSize={(n) => { setPageSize(n); update({ page: "" }, true); }} />
      </div>
    </>
  );
}

/* ---------------------------------------------------------------- overview (HR / admin) */

function Overview() {
  const { data } = useQuery({ queryKey: ["employees", "overview"], queryFn: () => api<EmployeeOverview>("/api/employees/overview/") });
  const t = data?.totals;
  const maxDept = Math.max(1, ...(data?.by_department.map((d) => d.count) ?? []));
  const maxRole = Math.max(1, ...(data?.by_role.map((r) => r.count) ?? []));

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-5">
        <StatCard label="Total employees" value={t?.total} icon={<Users size={20} />} tone="bg-gradient-to-br from-indigo-500 to-violet-600"
          hint={t && <>{t.pending_invites} haven't activated yet</>} to="/employees" />
        <StatCard label="Active" value={t?.active} icon={<Users size={20} />} tone="bg-gradient-to-br from-emerald-500 to-teal-600"
          to="/employees?status=active" />
        <StatCard label="On leave today" value={t?.on_leave_today} icon={<Plane size={20} />} tone="bg-gradient-to-br from-sky-500 to-blue-600"
          hint="Approved leave or long leave" />
        <StatCard label="New this month" value={t?.new_this_month} icon={<UserPlus size={20} />} tone="bg-gradient-to-br from-teal-500 to-emerald-600"
          hint={t && <>{t.upcoming_joiners} joining later</>} />
        <StatCard label="Left this year" value={t?.left_this_year} icon={<UserMinus size={20} />} tone="bg-gradient-to-br from-slate-500 to-slate-700"
          hint={t && <>{t.serving_notice} serving notice</>} to="/employees?status=resigned" />
      </div>

      <div className="grid gap-6 lg:grid-cols-3">
        <Panel title="By department">
          <Bars rows={data?.by_department.map((d) => ({ key: d.id, label: d.name, count: d.count, to: `/employees?department=${d.id}` }))} max={maxDept}
            icon={<Building2 size={16} className="shrink-0 text-slate-400" />} color="bg-indigo-500" />
        </Panel>
        <Panel title="By role">
          <Bars rows={data?.by_role.map((r) => ({ key: r.role, label: r.label, count: r.count, to: `/employees?role=${r.role}` }))} max={maxRole} color="bg-violet-500" />
          {data && (
            <p className="mt-4 border-t border-slate-100 pt-3 text-xs text-slate-500">
              {data.by_employment_type.filter((x) => x.count).map((x) => `${x.count} ${x.label.toLowerCase()}`).join(" · ")}
            </p>
          )}
        </Panel>
        <Panel title={`Without a reporting manager${t ? ` · ${t.without_manager}` : ""}`}
          action={t?.without_manager ? <Link to="/employees?no_manager=true" className="text-sm font-medium text-brand-600 hover:text-brand-700">View all</Link> : undefined}>
          <People list={data?.without_manager} empty="Everyone has a manager." />
        </Panel>
        <Panel title="Work anniversaries · next 30 days">
          <People list={data?.anniversaries} empty="None coming up." icon={<Cake size={14} />}
            badge={(p) => `${p.years} yr${p.years === 1 ? "" : "s"} · ${p.date && formatDate(p.date)}`} />
        </Panel>
        <Panel title="On leave today">
          <People list={data?.on_leave_today} empty="Everyone's in." />
        </Panel>
        <Panel title="Joiners">
          <People list={[...(data?.new_joiners ?? []), ...(data?.upcoming_joiners ?? [])]} loading={!data} empty="No joiners this month."
            badge={(p) => p.date ? formatDate(p.date) : ""} />
        </Panel>
        {!!data?.leaving.length && (
          <Panel title="Serving notice">
            <People list={data.leaving} empty="" icon={<Clock size={14} />} badge={(p) => p.date ? `Last day ${formatDate(p.date)}` : "No date"} />
          </Panel>
        )}
        {!!data?.recently_left.length && (
          <Panel title="Recently left" action={<Link to="/employees?status=resigned" className="text-sm font-medium text-brand-600 hover:text-brand-700">View all</Link>}>
            <People list={data.recently_left} empty="" badge={(p) => p.date ? formatDate(p.date) : ""} />
          </Panel>
        )}
        {!!t?.pending_invites && (
          <Panel title="Pending invites">
            <p className="text-sm text-slate-600"><Mail size={16} className="mr-1 inline text-violet-500" />
              <b>{t.pending_invites}</b> {t.pending_invites === 1 ? "person hasn't" : "people haven't"} set a password yet. Resend the invite from their profile.</p>
          </Panel>
        )}
      </div>
    </div>
  );
}

function Bars({ rows, max, color, icon }: { rows?: { key: string | number; label: string; count: number; to: string }[]; max: number; color: string; icon?: ReactNode }) {
  if (!rows) return <Skeleton className="h-32" />;
  return (
    <ul className="space-y-3">
      {rows.map((r) => (
        <li key={r.key}>
          <Link to={r.to} className="flex items-center gap-3 text-sm hover:opacity-80">
            {icon}
            <span className="w-28 truncate text-slate-600">{r.label}</span>
            <div className="h-2 flex-1 rounded-full bg-slate-100"><div className={`h-full rounded-full ${color}`} style={{ width: `${(r.count / max) * 100}%` }} /></div>
            <span className="w-6 text-right font-semibold">{r.count}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}

function People({ list, empty, badge, icon, loading }: {
  list?: PersonCard[]; empty: string; badge?: (p: PersonCard) => string; icon?: ReactNode; loading?: boolean;
}) {
  if (!list || loading) return <Skeleton className="h-32" />;
  if (!list.length) return <p className="py-6 text-center text-sm text-slate-500">{empty}</p>;
  return (
    <div className="-mx-2">
      {list.map((p) => (
        <Link key={p.id} to={`/employees/${p.id}`} className="flex items-center gap-3 rounded-lg px-2 py-2 hover:bg-slate-50">
          <Avatar name={p.name} photo={p.photo} size={32} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-semibold text-slate-800">{p.name}</span>
            <span className="block truncate text-xs text-slate-500">{p.designation} · {p.department}</span>
          </span>
          {badge && <span className="chip shrink-0 bg-slate-100 text-slate-600">{icon}{badge(p)}</span>}
        </Link>
      ))}
    </div>
  );
}
