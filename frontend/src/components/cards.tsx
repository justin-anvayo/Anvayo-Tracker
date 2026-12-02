import { ArrowRight } from "lucide-react";
import { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Skeleton } from "./ui";

/** Dashboard building blocks shared by the main dashboard and the employee overview. */
export function StatCard({ label, value, icon, tone, hint, to }: {
  label: string; value: number | undefined; icon: ReactNode; tone: string; hint?: ReactNode; to?: string;
}) {
  const body = (
    <div className="card group relative h-full overflow-hidden p-5 transition hover:-translate-y-0.5 hover:shadow-lg">
      <div className={`absolute -right-6 -top-6 h-24 w-24 rounded-full opacity-10 transition group-hover:scale-125 ${tone}`} />
      <div className="flex items-start justify-between">
        <div>
          <p className="text-sm font-medium text-slate-500">{label}</p>
          {value === undefined ? <Skeleton className="mt-2 h-9 w-16" /> : <p className="mt-1 text-3xl font-bold tracking-tight text-slate-900">{value.toLocaleString()}</p>}
        </div>
        <div className={`hidden h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-lg sm:flex ${tone}`}>{icon}</div>
      </div>
      {hint && <p className="mt-3 text-xs text-slate-500">{hint}</p>}
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
}

export function Panel({ title, action, children, className = "" }: { title: string; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card flex flex-col ${className}`}>
      <div className="flex items-center justify-between px-5 pb-2 pt-5">
        <h2 className="font-semibold text-slate-900">{title}</h2>
        {action}
      </div>
      <div className="flex-1 px-5 pb-5">{children}</div>
    </section>
  );
}

export function ViewAll({ to }: { to: string }) {
  return <Link to={to} className="inline-flex items-center gap-1 text-sm font-medium text-brand-600 hover:text-brand-700">View all <ArrowRight size={14} /></Link>;
}
