import { useQuery } from "@tanstack/react-query";
import { Bug as BugIcon, ListTodo } from "lucide-react";
import { Link } from "react-router-dom";
import { api } from "../api";

/**
 * Tasks and bugs share one screen; these underline tabs switch between them, under a normal page title.
 * Tasks = planned work (tasks, stories, epics); Bugs = things that are broken, verified by QA.
 * The open counts come from the dashboard query the sidebar already loads, so they cost nothing extra.
 */
export function WorkSwitch({ active }: { active: "tasks" | "bugs" }) {
  const { data } = useQuery({
    queryKey: ["dashboard"], staleTime: 30_000,
    queryFn: () => api<{ totals: { open: number; bugs_open: number } }>("/api/dashboard/"),
  });
  const items = [
    { key: "tasks", to: "/issues", label: "Tasks", Icon: ListTodo, open: data?.totals.open },
    { key: "bugs", to: "/bugs", label: "Bugs", Icon: BugIcon, open: data?.totals.bugs_open },
  ] as const;
  return (
    <nav aria-label="Tasks and bugs" className="-mt-2 mb-6 flex gap-6 border-b border-slate-200">
      {items.map(({ key, to, label, Icon, open }) => {
        const on = active === key;
        return (
          <Link key={key} to={to} aria-current={on ? "page" : undefined}
            className={`-mb-px flex items-center gap-2 border-b-2 px-1 pb-2.5 text-sm font-semibold transition ${
              on ? "border-brand-600 text-slate-900" : "border-transparent text-slate-500 hover:border-slate-300 hover:text-slate-800"}`}>
            <Icon size={16} className={on ? (key === "bugs" ? "text-rose-600" : "text-brand-600") : ""} />
            {label}
            {open !== undefined && (
              <span title={`${open} open`} className={`rounded-full px-1.5 text-[11px] font-semibold leading-5 ${
                on ? "bg-brand-50 text-brand-700" : "bg-slate-100 text-slate-500"}`}>{open}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}
