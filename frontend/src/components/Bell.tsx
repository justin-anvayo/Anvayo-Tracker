import { Bell as BellIcon, BellOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useNotifications } from "../notifications";
import { NotificationRow } from "./notificationKit";

export default function Bell() {
  const { unread, recent, connected, markRead, markAllRead } = useNotifications();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();

  useEffect(() => {
    const close = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, []);

  return (
    <div className="relative" ref={ref}>
      <button
        onClick={() => setOpen((o) => !o)}
        className="relative rounded-full p-2 text-slate-600 transition hover:bg-slate-100 hover:text-slate-900"
        aria-label={`Notifications, ${unread} unread`}
        title={connected ? "Live" : "Reconnecting…"}
      >
        <BellIcon size={21} />
        {unread > 0 && (
          <span className="absolute -right-0.5 -top-0.5 min-w-5 rounded-full bg-gradient-to-br from-rose-500 to-red-600 px-1.5 text-center text-[11px] font-bold leading-5 text-white shadow-sm ring-2 ring-surface">
            {unread > 99 ? "99+" : unread}
          </span>
        )}
        <span
          className={`absolute bottom-1 right-1 h-2 w-2 rounded-full ring-2 ring-surface ${connected ? "bg-green-500" : "bg-slate-300"}`}
        />
      </button>

      {open && (
        <div className="card absolute right-0 z-30 mt-2 w-96 max-w-[calc(100vw-2rem)] animate-fade-in overflow-hidden shadow-xl">
          <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3">
            <span className="font-semibold">Notifications</span>
            <button className="text-sm font-medium text-brand-600 hover:underline disabled:text-slate-400 disabled:no-underline" disabled={!unread} onClick={markAllRead}>
              Mark all as read
            </button>
          </div>
          <ul className="max-h-96 overflow-y-auto">
            {recent.length === 0 && <li className="flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-slate-500"><BellOff size={28} className="text-slate-300" />You're all caught up.</li>}
            {recent.map((n) => (
              <li key={n.id}>
                <NotificationRow compact n={n} onOpen={() => {
                  markRead(n.id);
                  setOpen(false);
                  if (n.link) navigate(n.link);
                }} />
              </li>
            ))}
          </ul>
          <div className="flex border-t border-slate-100 text-sm font-medium">
            <Link to="/notifications" onClick={() => setOpen(false)} className="flex-1 px-4 py-2.5 text-center text-brand-600 hover:bg-slate-50">View all</Link>
            <Link to="/settings/notifications" onClick={() => setOpen(false)} className="border-l border-slate-100 px-4 py-2.5 text-center text-slate-500 hover:bg-slate-50">Settings</Link>
          </div>
        </div>
      )}
    </div>
  );
}
