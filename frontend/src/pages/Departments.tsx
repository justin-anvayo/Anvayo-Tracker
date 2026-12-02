import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Building2, Plus, Trash2, Users } from "lucide-react";
import { FormEvent, useState } from "react";
import { Link } from "react-router-dom";
import { toast } from "sonner";
import { Pager, useClientPages } from "../components/Pager";
import { api } from "../api";
import { useConfirm } from "../confirm";
import { useAuth } from "../auth";
import { Avatar, PageHeader } from "../components/ui";
import type { Department } from "../types";

export default function Departments() {
  const { user } = useAuth();
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [name, setName] = useState("");
  const { data } = useQuery({ queryKey: ["departments"], queryFn: () => api<Department[]>("/api/departments/") });
  const paged = useClientPages(data);
  const offset = (paged.pager.page - 1) * paged.pager.size; // keeps each department's colour the same on every page

  const create = useMutation({
    mutationFn: () => api("/api/departments/", { method: "POST", json: { name } }),
    onSuccess: () => {
      setName("");
      qc.invalidateQueries({ queryKey: ["departments"] });
      toast.success("Department added.");
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/departments/${id}/`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["departments"] }),
    onError: (e) => toast.error((e as Error).message),
  });

  return (
    <div className="mx-auto max-w-5xl">
      <PageHeader title="Departments" subtitle={`${data?.length ?? 0} departments · ${data?.reduce((s, d) => s + d.employee_count, 0) ?? 0} people`} />
      {user?.permissions.manage_departments && (
        <form onSubmit={(e: FormEvent) => { e.preventDefault(); create.mutate(); }} className="card mb-6 flex gap-2 p-3">
          <input className="input" placeholder="New department name" value={name} onChange={(e) => setName(e.target.value)} required />
          <button className="btn-primary shrink-0" disabled={create.isPending}><Plus size={16} /> Add</button>
        </form>
      )}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {paged.rows?.map((d, i) => ({ d, idx: offset + i })).map(({ d, idx }) => (
          <li key={d.id} className="card group p-5 transition hover:-translate-y-0.5 hover:shadow-lg">
            <div className="flex items-start justify-between">
              <span className={`flex h-11 w-11 items-center justify-center rounded-xl text-white shadow-md ${["bg-indigo-500", "bg-pink-500", "bg-teal-500", "bg-amber-500", "bg-sky-500", "bg-violet-500"][idx % 6]}`}>
                <Building2 size={20} />
              </span>
              {user?.permissions.manage_departments && d.employee_count === 0 && (
                <button className="btn-ghost h-8 w-8 p-0 text-slate-400 hover:text-red-600" onClick={async () => {
                  if (await confirm({ title: `Delete ${d.name}?`, message: "The department has no employees. This can't be undone.", tone: "danger", confirmText: "Delete" })) remove.mutate(d.id);
                }} aria-label={`Delete ${d.name}`}><Trash2 size={16} /></button>
              )}
            </div>
            <h3 className="mt-4 font-semibold text-slate-900">{d.name}</h3>
            <Link to={`/employees?department=${d.id}`} className="mt-1 inline-flex items-center gap-1.5 text-sm text-slate-500 hover:text-brand-700">
              <Users size={14} /> {d.employee_count} employee{d.employee_count === 1 ? "" : "s"}
            </Link>
            {d.head_name && (
              <div className="mt-4 flex items-center gap-2 border-t border-slate-100 pt-3 text-xs text-slate-500">
                <Avatar name={d.head_name} size={22} /> Head: <span className="font-medium text-slate-700">{d.head_name}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
      <Pager {...paged.pager} noun="departments" bare />
    </div>
  );
}
