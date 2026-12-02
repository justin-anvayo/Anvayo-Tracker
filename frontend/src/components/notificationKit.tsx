// Shared look for notifications: category icons and colours, and one row used by the bell, the
// notification center and the workspace.
import { Bug, Clock, Eye, EyeOff, ListTodo, Megaphone, Palmtree, ShieldAlert, Trash2, Users } from "lucide-react";
import type { ReactNode } from "react";
import type { AppNotification, NotificationCategory } from "../types";
import { timeAgo } from "../util";

export const CATEGORY_META: Record<NotificationCategory, { label: string; icon: (size: number) => ReactNode; tile: string }> = {
  task: { label: "Tasks", icon: (s) => <ListTodo size={s} />, tile: "bg-blue-50 text-blue-600" },
  bug: { label: "Bugs", icon: (s) => <Bug size={s} />, tile: "bg-rose-50 text-rose-600" },
  hr: { label: "People", icon: (s) => <Users size={s} />, tile: "bg-violet-50 text-violet-600" },
  leave: { label: "Leave", icon: (s) => <Palmtree size={s} />, tile: "bg-teal-50 text-teal-600" },
  timesheet: { label: "Timesheets", icon: (s) => <Clock size={s} />, tile: "bg-amber-50 text-amber-600" },
  system: { label: "Company", icon: (s) => <Megaphone size={s} />, tile: "bg-orange-50 text-orange-600" },
};
export const CATEGORY_ORDER: NotificationCategory[] = ["task", "bug", "hr", "leave", "timesheet", "system"];

export function CategoryTile({ n, size = 36 }: { n: Pick<AppNotification, "category" | "important" | "is_read">; size?: number }) {
  const meta = CATEGORY_META[n.category] ?? CATEGORY_META.system;
  return (
    <span className="relative shrink-0">
      <span className={`flex items-center justify-center rounded-xl ${n.important ? "bg-red-50 text-red-600" : meta.tile}`} style={{ width: size, height: size }}>
        {n.important ? <ShieldAlert size={size * 0.47} /> : meta.icon(size * 0.47)}
      </span>
      {!n.is_read && <span className="absolute -right-0.5 -top-0.5 h-2.5 w-2.5 rounded-full bg-brand-600 ring-2 ring-surface" />}
    </span>
  );
}

/** One notification. Clicking opens it; the hover actions toggle read and delete. */
export function NotificationRow({ n, onOpen, onToggleRead, onDelete, compact = false }: {
  n: AppNotification;
  onOpen: () => void;
  onToggleRead?: () => void;
  onDelete?: () => void;
  compact?: boolean;
}) {
  return (
    <div className={`group relative flex gap-3 transition hover:bg-slate-50 ${compact ? "px-4 py-3" : "px-4 py-3.5"} ${n.is_read ? "" : "bg-brand-50/50"}`}>
      <button className="absolute inset-0" aria-label={`Open: ${n.title}`} onClick={onOpen} />
      <CategoryTile n={n} size={compact ? 32 : 36} />
      <span className="pointer-events-none min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className={`block min-w-0 truncate text-sm ${n.is_read ? "font-medium text-slate-700" : "font-semibold text-slate-900"}`}>{n.title}</span>
          {n.important && <span className="chip shrink-0 bg-red-50 py-0 text-[10px] font-bold uppercase text-red-700 ring-1 ring-red-200">Important</span>}
        </span>
        {n.message && <span className={`block text-sm text-slate-600 ${compact ? "truncate" : "line-clamp-2"}`}>{n.message}</span>}
        <span className="block text-xs text-slate-500">
          {n.actor_name ? `${n.actor_name} · ` : ""}{timeAgo(n.created_at)}{!compact && ` · ${n.category_label}`}
        </span>
      </span>
      {(onToggleRead || onDelete) && (
        <span className="relative z-10 flex shrink-0 items-start gap-0.5 opacity-0 transition group-focus-within:opacity-100 group-hover:opacity-100">
          {onToggleRead && (
            <button className="rounded-md p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700" title={n.is_read ? "Mark as unread" : "Mark as read"}
              aria-label={n.is_read ? "Mark as unread" : "Mark as read"} onClick={onToggleRead}>
              {n.is_read ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          )}
          {onDelete && (
            <button className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Delete" aria-label="Delete" onClick={onDelete}>
              <Trash2 size={15} />
            </button>
          )}
        </span>
      )}
    </div>
  );
}
