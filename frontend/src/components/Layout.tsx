import { BarChart3, Bell as BellIcon, Building, Building2, CalendarDays, ChevronDown, Clock, FolderKanban, Gauge, LayoutDashboard, ListTodo, LogOut, Megaphone, Menu, Palmtree, Plus, Search, Settings, ShieldCheck, User, UserPlus, Users, X } from "lucide-react";
import { FormEvent, ReactNode, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import { BrandLockup } from "./Brand";
import { api } from "../api";
import { useAuth } from "../auth";
import { useNotifications } from "../notifications";
import { ROLE_HINTS, RoleBadge } from "./RoleBadge";
import Bell from "./Bell";
import CreateIssueModal from "./CreateIssueModal";
import ThemeToggle from "./ThemeToggle";
import { Avatar } from "./ui";

type Item = { to: string; label: string; icon: typeof Users; badge?: ReactNode };

function CountBadge({ n }: { n?: number }) {
  return n ? <span className="ml-auto rounded-full bg-amber-500 px-2 text-xs font-semibold leading-5 text-white">{n}</span> : null;
}

function Sidebar({ onNavigate }: { onNavigate?: () => void }) {
  const { unread } = useNotifications();
  const { user } = useAuth();
  // Pending approvals for this user; shares the dashboard query cache.
  const { data: dash } = useQuery({ queryKey: ["dashboard"], queryFn: () => api<{ me: { approvals: { leave: number; time: number } } }>("/api/dashboard/"), staleTime: 30_000 });
  const approvals = dash?.me?.approvals;
  const perms = user?.permissions;
  const work: Item[] = [
    { to: "/projects", label: perms?.all_projects ? "All projects" : "My projects", icon: FolderKanban },
    { to: "/issues", label: "Tasks & bugs", icon: ListTodo },
    { to: "/calendar", label: "Calendar", icon: CalendarDays },
  ];
  if (perms?.view_workload) work.splice(work.length - 1, 0, { to: "/workload", label: "Workload", icon: Gauge });
  if (perms?.log_time || perms?.view_team_time) work.push({ to: "/time", label: "Time tracking", icon: Clock, badge: <CountBadge n={approvals?.time} /> });
  const people: Item[] = [{ to: "/employees", label: perms?.manage_people ? "Employees" : "Directory", icon: Users }];
  if (perms?.manage_people || perms?.manage_projects) people.push({ to: "/departments", label: "Departments", icon: Building2 });
  people.push({ to: "/leave", label: "Leave", icon: Palmtree, badge: <CountBadge n={approvals?.leave} /> });
  const insights: Item[] = perms?.reports.length ? [{ to: "/reports", label: "Reports", icon: BarChart3 }] : [];
  if (perms?.view_company_overview) insights.unshift({ to: "/overview", label: "Company overview", icon: Building });
  const admin: Item[] = [];
  if (perms?.manage_people) {
    admin.push({ to: "/employees/new", label: "Register employee", icon: UserPlus });
    admin.push({ to: "/notifications?announce=1", label: "Announcements", icon: Megaphone });
  }
  if (perms?.manage_projects) admin.push({ to: "/projects?new=1", label: "New project", icon: Plus });

  // HR works mostly with people, so People comes first for them.
  const hrFirst = user?.role === "hr";
  const groups: { title: string; items: Item[] }[] = [
    {
      title: "Overview",
      // Developers live in their workspace, so it comes first for them.
      items: perms?.work_on_issues
        ? (user?.role === "developer"
          ? [{ to: "/workspace", label: "My workspace", icon: User }, { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard }]
          : [{ to: "/dashboard", label: "Dashboard", icon: LayoutDashboard }, { to: "/workspace", label: "My workspace", icon: User }])
        : [{ to: "/dashboard", label: "Dashboard", icon: LayoutDashboard }],
    },
    ...(hrFirst ? [{ title: "People", items: people }, { title: "Work", items: work }] : [{ title: "Work", items: work }, { title: "People", items: people }]),
    ...(insights.length ? [{ title: "Insights", items: insights }] : []),
    ...(admin.length ? [{ title: "Manage", items: admin }] : []),
    {
      title: "Inbox",
      items: [
        {
          to: "/notifications", label: "Notifications", icon: BellIcon,
          badge: unread > 0 ? <span className="ml-auto rounded-full bg-brand-500 px-2 text-xs font-semibold leading-5 text-white">{unread > 99 ? "99+" : unread}</span> : null,
        },
        { to: "/settings/notifications", label: "Settings", icon: Settings },
      ],
    },
  ];

  const location = useLocation();
  // Links with a query string are only active when the query matches too. "Tasks & bugs" covers both tabs.
  const cls = (to: string) => ({ isActive }: { isActive: boolean }) => {
    const [, qs] = to.split("?");
    const active = qs ? isActive && location.search === `?${qs}` : isActive || (to === "/issues" && location.pathname.startsWith("/bugs"));
    return `group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${
      active ? "bg-white/10 text-white shadow-inner" : "text-slate-400 hover:bg-white/5 hover:text-slate-100"
    }`;
  };

  return (
    <div className="theme-fixed flex h-full flex-col bg-slate-950 px-3 py-5">
      <Link to="/" className="mb-8 px-3" onClick={onNavigate}><BrandLockup onDark /></Link>

      <nav className="flex-1 space-y-6 overflow-y-auto">
        {groups.map((g) => (
          <div key={g.title}>
            <p className="mb-1.5 px-3 text-[11px] font-semibold uppercase tracking-wider text-slate-500">{g.title}</p>
            <div className="space-y-0.5">
              {g.items.map(({ to, label, icon: Icon, badge }) => (
                <NavLink key={to} to={to} end={to === "/employees"} className={cls(to)} onClick={onNavigate}>
                  <Icon size={18} className="shrink-0" />
                  {label}
                  {badge}
                </NavLink>
              ))}
            </div>
          </div>
        ))}

      </nav>

      {user && (
        <div className="mt-4 rounded-xl bg-white/5 p-3 ring-1 ring-surface/10">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-300"><ShieldCheck size={14} className="text-emerald-400" /> Your access</div>
          <p className="mt-1 text-xs leading-relaxed text-slate-400">{ROLE_HINTS[user.role]}</p>
        </div>
      )}
    </div>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  return (
    <div className="relative" ref={ref}>
      <button onClick={() => setOpen((o) => !o)} className="flex items-center gap-2 rounded-full p-1 pr-2 hover:bg-slate-100">
        <Avatar name={user?.full_name} size={32} />
        <span className="hidden text-left leading-tight sm:block">
          <span className="block text-sm font-semibold">{user?.full_name}</span>
          <span className="mt-0.5 block">{user && <RoleBadge role={user.role} />}</span>
        </span>
        <ChevronDown size={16} className="hidden text-slate-400 sm:block" />
      </button>
      {open && (
        <div className="card absolute right-0 z-30 mt-2 w-56 animate-fade-in p-1.5">
          <div className="border-b border-slate-100 px-3 py-2">
            <p className="truncate text-sm font-semibold">{user?.full_name}</p>
            <p className="truncate text-xs text-slate-500">{user?.email}</p>
            {user && <p className="mt-2 flex items-center gap-2"><RoleBadge role={user.role} /></p>}
          </div>
          {[
            { label: "My profile", icon: User, to: "/profile" },
            { label: "Settings", icon: Settings, to: "/settings/notifications" },
          ].map(({ label, icon: Icon, to }) => (
            <button key={to} onClick={() => { setOpen(false); navigate(to); }}
              className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-slate-700 hover:bg-slate-50">
              <Icon size={16} /> {label}
            </button>
          ))}
          <button onClick={logout} className="flex w-full items-center gap-2.5 rounded-lg px-3 py-2 text-sm text-red-600 hover:bg-red-50">
            <LogOut size={16} /> Log out
          </button>
        </div>
      )}
    </div>
  );
}

export default function Layout() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [drawer, setDrawer] = useState(false);
  const [creating, setCreating] = useState(false);
  const [q, setQ] = useState("");

  useEffect(() => setDrawer(false), [location.pathname]);

  // "c" opens quick create, like Jira
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "c" && !e.metaKey && !e.ctrlKey && !["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) && user?.permissions.work_on_issues) {
        e.preventDefault();
        setCreating(true);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [user]);

  const search = (e: FormEvent) => {
    e.preventDefault();
    const term = q.trim();
    if (!term) return;
    const isKey = /^[A-Za-z][A-Za-z0-9]{1,9}-\d+$/.test(term);
    navigate(isKey ? `/issues?key=${encodeURIComponent(term)}` : `/issues?search=${encodeURIComponent(term)}`);
    setQ("");
  };

  return (
    <div className="flex min-h-screen">
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-64 lg:block"><Sidebar /></aside>

      {drawer && (
        <div className="fixed inset-0 z-40 lg:hidden">
          <div className="absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setDrawer(false)} />
          <div className="absolute inset-y-0 left-0 w-72 animate-fade-in">
            <Sidebar onNavigate={() => setDrawer(false)} />
            <button onClick={() => setDrawer(false)} className="absolute right-3 top-5 rounded-md p-1 text-slate-400 hover:text-white" aria-label="Close menu"><X size={20} /></button>
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col lg:pl-64">
        <header className="sticky top-0 z-20 flex h-16 items-center gap-3 border-b border-slate-200/80 bg-surface/80 px-4 backdrop-blur-md md:px-6">
          <button className="btn-ghost lg:hidden" onClick={() => setDrawer(true)} aria-label="Open menu"><Menu size={20} /></button>
          <form onSubmit={search} className="relative max-w-md flex-1">
            <Search size={16} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
            <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tasks & bugs, or jump to a key (WEB-12)…"
              className="input rounded-full border-transparent bg-slate-100 pl-9 shadow-none focus:bg-surface" />
          </form>
          <div className="ml-auto flex items-center gap-2">
            {user?.permissions.edit_issues && (
              <button className="btn-primary hidden rounded-full sm:inline-flex" onClick={() => setCreating(true)} title="Create issue (C)">
                <Plus size={16} strokeWidth={2.5} /> Create
              </button>
            )}
            <ThemeToggle />
            <Bell />
            <div className="mx-1 hidden h-6 w-px bg-slate-200 sm:block" />
            <UserMenu />
          </div>
        </header>

        <main className="flex-1 p-4 md:p-8">
          <div className="animate-fade-in" key={location.pathname}><Outlet /></div>
        </main>
      </div>

      {user?.permissions.work_on_issues && (
        <button onClick={() => setCreating(true)} aria-label="Create issue"
          className="btn-primary fixed bottom-5 right-5 z-20 h-14 w-14 rounded-full p-0 shadow-xl sm:hidden">
          <Plus size={24} />
        </button>
      )}
      <CreateIssueModal open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}
