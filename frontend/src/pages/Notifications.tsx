// Notification center: the signed-in person's history, by category, with unread counts and deep links.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BellOff, CheckCheck, Megaphone, Search, SearchX, Settings, ShieldAlert } from "lucide-react";
import { FormEvent, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { api } from "../api";
import { useAuth } from "../auth";
import { CATEGORY_META, CATEGORY_ORDER, NotificationRow } from "../components/notificationKit";
import { departmentOptions } from "../components/options";
import { Pager, useServerPages } from "../components/Pager";
import Select from "../components/Select";
import { EmptyState, PageHeader, Skeleton } from "../components/ui";
import { useNotifications } from "../notifications";
import type { AppNotification, Department, NotificationCategory, Page } from "../types";

type Filter = "all" | "unread" | NotificationCategory;

function dayLabel(iso: string) {
  const d = new Date(iso);
  const today = new Date();
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((start(today) - start(d)) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  if (diff < 7) return d.toLocaleDateString(undefined, { weekday: "long" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "long", year: d.getFullYear() === today.getFullYear() ? undefined : "numeric" });
}

export default function Notifications() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const { unread, reload } = useNotifications();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const filter = (params.get("show") ?? "all") as Filter;
  const q = params.get("q") ?? "";
  const days = params.get("days") ?? "";
  const setParam = (k: string, v: string) => {
    const next = new URLSearchParams(params);
    if (v) next.set(k, v); else next.delete(k);
    setParams(next, { replace: true });
  };
  const [text, setText] = useState(q);
  useEffect(() => setText(q), [q]);
  useEffect(() => {
    const t = setTimeout(() => text.trim() !== q && setParam("q", text.trim()), 300);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  const narrowed = !!(q || days);
  const query = [
    filter === "all" ? "" : filter === "unread" ? "is_read=false" : `category=${filter}`,
    q ? `search=${encodeURIComponent(q)}` : "",
    days ? `days=${days}` : "",
  ].filter(Boolean).join("&");

  // `unread` in the keys refetches whenever a live notification arrives or something is read elsewhere.
  const { data: counts } = useQuery({
    queryKey: ["notifications", "counts", unread],
    queryFn: () => api<{ count: number; by_category: Record<NotificationCategory, number> }>("/api/notifications/unread-count/"),
  });
  const paging = useServerPages(query);
  const list = useQuery({
    queryKey: ["notifications", "center", query, unread, paging.params], placeholderData: keepPreviousData,
    queryFn: () => api<Page<AppNotification>>(`/api/notifications/?${paging.params}&${query}`),
  });
  const items = list.data?.results ?? [];

  const refresh = () => { qc.invalidateQueries({ queryKey: ["notifications"] }); reload(); };
  const act = useMutation({
    mutationFn: ({ n, op }: { n: AppNotification; op: "read" | "unread" | "delete" }) =>
      op === "delete" ? api(`/api/notifications/${n.id}/`, { method: "DELETE" }) : api(`/api/notifications/${n.id}/${op}/`, { method: "POST" }),
    onSuccess: refresh,
    onError: (e) => toast.error((e as Error).message),
  });
  const readAll = useMutation({
    mutationFn: () => api(`/api/notifications/read-all/${filter !== "all" && filter !== "unread" ? `?category=${filter}` : ""}`, { method: "POST" }),
    onSuccess: refresh,
  });

  const scopeUnread = filter === "all" || filter === "unread" ? counts?.count ?? unread : counts?.by_category[filter] ?? 0;
  const tabs: { key: Filter; label: string; n?: number }[] = [
    { key: "all", label: "All" },
    { key: "unread", label: "Unread", n: counts?.count },
    ...CATEGORY_ORDER.map((c) => ({ key: c as Filter, label: CATEGORY_META[c].label, n: counts?.by_category[c] })),
  ];

  let lastDay = "";
  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Notifications" subtitle={unread ? `${unread} unread` : "You're all caught up"}
        actions={<>
          <Link to="/settings/notifications" className="btn-secondary"><Settings size={16} /> Settings</Link>
          <button className="btn-secondary" disabled={!scopeUnread || readAll.isPending} onClick={() => readAll.mutate()}>
            <CheckCheck size={16} /> {filter === "all" || filter === "unread" ? "Mark all as read" : `Mark ${CATEGORY_META[filter].label.toLowerCase()} read`}
          </button>
        </>} />

      {user?.permissions.announce && <AnnounceForm />}

      <div className="mb-3 flex gap-1.5 overflow-x-auto pb-1">
        {tabs.map((t) => (
          <button key={t.key} onClick={() => setParam("show", t.key === "all" ? "" : t.key)}
            className={`flex shrink-0 items-center gap-1.5 rounded-full px-3.5 py-1.5 text-sm font-medium transition ${filter === t.key ? "bg-brand-600 text-white shadow-sm" : "bg-surface text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50"}`}>
            {t.label}
            {!!t.n && <span className={`rounded-full px-1.5 text-[11px] font-bold leading-[18px] ${filter === t.key ? "bg-white/25 text-white" : "bg-brand-50 text-brand-700"}`}>{t.n}</span>}
          </button>
        ))}
      </div>

      <div className="mb-3 flex flex-wrap gap-2">
        <div className="relative min-w-[14rem] flex-1">
          <Search size={15} className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input className="input h-10 pl-9" placeholder="Search title, message or who it's from" value={text}
            onChange={(e) => setText(e.target.value)} aria-label="Search notifications" />
        </div>
        <div className="w-44"><Select aria-label="When" value={days} onChange={(v) => setParam("days", v)}
          options={[{ value: "", label: "Any time" }, { value: "1", label: "Today" }, { value: "7", label: "Last 7 days" }, { value: "30", label: "Last 30 days" }, { value: "90", label: "Last 90 days" }]} /></div>
        {narrowed && <button className="px-1 text-sm font-medium text-slate-500 hover:text-slate-800" onClick={() => { const next = new URLSearchParams(params); next.delete("q"); next.delete("days"); setParams(next, { replace: true }); }}>Clear</button>}
      </div>

      <div className="card overflow-hidden">
        {list.isLoading && <div className="space-y-2 p-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14" />)}</div>}
        {!list.isLoading && items.length === 0 && narrowed && (
          <EmptyState icon={<SearchX size={26} />} title="No notifications match" text="Try other words or a longer time range." />
        )}
        {!list.isLoading && items.length === 0 && !narrowed && (
          <EmptyState icon={<BellOff size={26} />} title={filter === "unread" ? "No unread notifications" : "Nothing here yet"}
            text="New notifications appear here instantly." />
        )}
        {items.map((n) => {
          const day = dayLabel(n.created_at);
          const header = day !== lastDay;
          lastDay = day;
          return (
            <div key={n.id}>
              {header && <p className="border-y border-slate-100 bg-slate-50/70 px-4 py-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-500 first:border-t-0">{day}</p>}
              <NotificationRow n={n}
                onOpen={() => {
                  if (!n.is_read) act.mutate({ n, op: "read" });
                  if (n.link && n.link !== "/notifications") navigate(n.link);
                }}
                onToggleRead={() => act.mutate({ n, op: n.is_read ? "unread" : "read" })}
                onDelete={() => act.mutate({ n, op: "delete" })} />
            </div>
          );
        })}
        <Pager {...paging.pager(list.data?.count)} noun="notifications" />
      </div>
    </div>
  );
}

function AnnounceForm() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const [open, setOpen] = useState(false);

  // Sidebar "Announcements" links here with ?announce=1
  useEffect(() => {
    if (params.get("announce")) {
      setOpen(true);
      setParams({}, { replace: true });
    }
  }, [params, setParams]);
  const [title, setTitle] = useState("");
  const [message, setMessage] = useState("");
  const [department, setDepartment] = useState("");
  const [important, setImportant] = useState(false);
  const { data: departments } = useQuery({ queryKey: ["departments"], queryFn: () => api<Department[]>("/api/departments/") });

  const send = useMutation({
    mutationFn: () =>
      api<{ sent: number }>("/api/notifications/announce/", {
        method: "POST",
        json: { title, message, department: department ? Number(department) : null, important },
      }),
    onSuccess: (r) => {
      toast.success(`${important ? "Update" : "Announcement"} sent to ${r.sent} people.`);
      setTitle("");
      setMessage("");
      setImportant(false);
      setOpen(false);
      qc.invalidateQueries({ queryKey: ["notifications"] });
    },
    onError: (e) => toast.error((e as Error).message),
  });

  if (!open) return <button className="btn-primary mb-4" onClick={() => setOpen(true)}><Megaphone size={16} /> New announcement</button>;

  return (
    <form className="card mb-4 space-y-3 p-4" onSubmit={(e: FormEvent) => { e.preventDefault(); send.mutate(); }}>
      <input className="input" placeholder="Title, e.g. Office closed on Friday" value={title} onChange={(e) => setTitle(e.target.value)} required />
      <textarea className="input" rows={3} placeholder="Message (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />
      <label className={`flex cursor-pointer items-start gap-2.5 rounded-lg p-2.5 text-sm ring-1 transition ${important ? "bg-red-50 ring-red-200" : "ring-slate-200"}`}>
        <input type="checkbox" className="mt-0.5" checked={important} onChange={(e) => setImportant(e.target.checked)} />
        <span>
          <span className="flex items-center gap-1.5 font-medium"><ShieldAlert size={14} className="text-red-600" /> Important administrative update</span>
          <span className="block text-xs text-slate-500">Always shown in the app (people can't mute it), stays on screen until dismissed, and goes by push and email unless someone turned those channels off. Use sparingly.</span>
        </span>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-64">
          <Select aria-label="Send to" value={department} onChange={setDepartment}
            options={[{ value: "", label: "Everyone", hint: "All active employees", icon: <Megaphone size={16} className="text-amber-500" /> },
              ...departmentOptions(departments).map((o) => ({ ...o, label: `${o.label} only` }))]} />
        </div>
        <div className="ml-auto flex gap-2">
          <button type="button" className="btn-secondary" onClick={() => setOpen(false)}>Cancel</button>
          <button className="btn-primary" disabled={send.isPending}>Send now</button>
        </div>
      </div>
    </form>
  );
}
