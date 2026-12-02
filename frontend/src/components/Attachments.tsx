// Evidence and files on an issue or bug: upload many, preview images, play videos, caption, replace, remove.
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Download, FileText, Film, ImageIcon, Paperclip, Pencil, RefreshCw, Trash2, Upload, X } from "lucide-react";
import { DragEvent, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../api";
import { useConfirm } from "../confirm";
import { fmtBytes } from "../lib/meta";
import type { Attachment } from "../types";
import { timeAgo } from "../util";

export const ACCEPT = "image/*,video/*,.txt,.log,.json,.har,.csv,.pdf,.zip";

/** Pick or drop files. Shows the chosen list with remove buttons. */
export function FileDrop({ files, onChange, hint }: { files: File[]; onChange: (f: File[]) => void; hint?: string }) {
  const input = useRef<HTMLInputElement>(null);
  const [over, setOver] = useState(false);
  const add = (list: FileList | null) => list && onChange([...files, ...Array.from(list)]);
  return (
    <div>
      <div onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
        onDrop={(e: DragEvent) => { e.preventDefault(); setOver(false); add(e.dataTransfer.files); }}
        className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border-2 border-dashed px-4 py-5 text-center text-sm transition ${over ? "border-brand-400 bg-brand-50" : "border-slate-200 hover:border-brand-300 hover:bg-slate-50"}`}>
        <Upload size={20} className="text-slate-400" />
        <span className="font-medium text-slate-700">Drop screenshots, recordings or logs, or click to choose</span>
        <span className="text-xs text-slate-400">{hint ?? "Images and files up to 20 MB, videos up to 100 MB"}</span>
        <input ref={input} type="file" multiple accept={ACCEPT} className="hidden" onChange={(e) => { add(e.target.files); e.target.value = ""; }} />
      </div>
      {files.length > 0 && (
        <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
          {files.map((f, i) => (
            <li key={`${f.name}-${i}`} className="flex items-center gap-2 rounded-lg bg-slate-50 px-2.5 py-1.5 text-xs">
              {f.type.startsWith("image/") ? <img src={URL.createObjectURL(f)} alt="" className="h-8 w-8 rounded object-cover" />
                : <KindIcon kind={f.type.startsWith("video/") ? "video" : "file"} />}
              <span className="min-w-0 flex-1 truncate font-medium text-slate-700">{f.name}</span>
              <span className="text-slate-400">{fmtBytes(f.size)}</span>
              <button type="button" onClick={() => onChange(files.filter((_, j) => j !== i))} className="text-slate-400 hover:text-red-600" aria-label={`Remove ${f.name}`}><X size={14} /></button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function KindIcon({ kind }: { kind: Attachment["kind"] }) {
  const Icon = kind === "image" ? ImageIcon : kind === "video" ? Film : kind === "log" ? FileText : Paperclip;
  return <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded bg-slate-100 text-slate-500"><Icon size={15} /></span>;
}

export default function Attachments({ issueId, attachments, canUpload, onChanged }: {
  issueId: number;
  attachments: Attachment[];
  canUpload: boolean;
  onChanged: () => void;
}) {
  const qc = useQueryClient();
  const confirm = useConfirm();
  const [files, setFiles] = useState<File[]>([]);
  const [caption, setCaption] = useState("");
  const [preview, setPreview] = useState<Attachment | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const replaceInput = useRef<HTMLInputElement>(null);
  const [replacing, setReplacing] = useState<Attachment | null>(null);

  const done = () => { onChanged(); qc.invalidateQueries({ queryKey: ["issues"] }); };

  const upload = useMutation({
    mutationFn: () => {
      const body = new FormData();
      files.forEach((f) => body.append("files", f));
      if (caption.trim()) body.append("caption", caption.trim());
      return api<Attachment[]>(`/api/issues/${issueId}/attachments/`, { method: "POST", body });
    },
    onSuccess: (list) => { setFiles([]); setCaption(""); toast.success(`${list.length} file${list.length > 1 ? "s" : ""} attached.`); done(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const saveCaption = useMutation({
    mutationFn: ({ id, text }: { id: number; text: string }) => api(`/api/attachments/${id}/`, { method: "PATCH", json: { caption: text } }),
    onSuccess: () => { setEditing(null); done(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const replace = useMutation({
    mutationFn: ({ id, file }: { id: number; file: File }) => {
      const body = new FormData();
      body.append("file", file);
      return api(`/api/attachments/${id}/replace/`, { method: "POST", body });
    },
    onSuccess: () => { toast.success("File replaced."); done(); },
    onError: (e) => toast.error((e as Error).message),
  });
  const remove = useMutation({
    mutationFn: (id: number) => api(`/api/attachments/${id}/`, { method: "DELETE" }),
    onSuccess: () => { toast.success("File removed."); done(); },
    onError: (e) => toast.error((e as Error).message),
  });

  const media = attachments.filter((a) => a.kind === "image" || a.kind === "video");
  const other = attachments.filter((a) => a.kind !== "image" && a.kind !== "video");

  const Actions = ({ a }: { a: Attachment }) => (
    <div className="flex items-center gap-0.5">
      <a href={`${a.url}?download=1`} className="btn-ghost h-7 w-7 p-0" title="Download" aria-label={`Download ${a.name}`} onClick={(e) => e.stopPropagation()}><Download size={14} /></a>
      {a.can_change && (
        <>
          <button className="btn-ghost h-7 w-7 p-0" title="Describe" aria-label="Edit description" onClick={(e) => { e.stopPropagation(); setEditing(a.id); setDraft(a.caption); }}><Pencil size={14} /></button>
          <button className="btn-ghost h-7 w-7 p-0" title="Replace file" aria-label="Replace file" onClick={(e) => { e.stopPropagation(); setReplacing(a); replaceInput.current?.click(); }}><RefreshCw size={14} /></button>
          <button className="btn-ghost h-7 w-7 p-0 hover:text-red-600" title="Remove" aria-label={`Remove ${a.name}`} onClick={async (e) => {
            e.stopPropagation();
            if (await confirm({ title: `Remove ${a.name}?`, message: "It will be deleted for everyone. The history keeps a note that it was removed.", tone: "danger", confirmText: "Remove" })) remove.mutate(a.id);
          }}><Trash2 size={14} /></button>
        </>
      )}
    </div>
  );

  const Caption = ({ a }: { a: Attachment }) => editing === a.id ? (
    <form className="mt-1.5 flex gap-1.5" onSubmit={(e) => { e.preventDefault(); saveCaption.mutate({ id: a.id, text: draft }); }}>
      <input className="input h-8 text-xs" value={draft} onChange={(e) => setDraft(e.target.value)} autoFocus placeholder="What does this show?" />
      <button className="btn-primary h-8 px-2.5 text-xs">Save</button>
      <button type="button" className="btn-secondary h-8 px-2.5 text-xs" onClick={() => setEditing(null)}>Cancel</button>
    </form>
  ) : a.caption ? <p className="mt-1 whitespace-pre-wrap text-xs text-slate-600">{a.caption}</p> : null;

  return (
    <div className="space-y-4">
      <input ref={replaceInput} type="file" accept={ACCEPT} className="hidden" onChange={(e) => {
        const f = e.target.files?.[0];
        if (f && replacing) replace.mutate({ id: replacing.id, file: f });
        e.target.value = "";
        setReplacing(null);
      }} />

      {media.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {media.map((a) => (
            <figure key={a.id} className="overflow-hidden rounded-xl border border-slate-200 bg-slate-50">
              {a.kind === "image" ? (
                <button className="block w-full" onClick={() => setPreview(a)} aria-label={`Preview ${a.name}`}>
                  <img src={a.url} alt={a.caption || a.name} loading="lazy" className="h-44 w-full object-cover transition hover:opacity-90" />
                </button>
              ) : (
                <video src={a.url} controls preload="metadata" className="h-44 w-full bg-black" />
              )}
              <figcaption className="px-3 py-2">
                <div className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-slate-700" title={a.name}>{a.name}</span>
                  <Actions a={a} />
                </div>
                <p className="text-[11px] text-slate-400">{fmtBytes(a.size)} · {a.uploaded_by_detail?.full_name ?? "Someone"} · {timeAgo(a.created_at)}</p>
                <Caption a={a} />
              </figcaption>
            </figure>
          ))}
        </div>
      )}

      {other.length > 0 && (
        <ul className="divide-y divide-slate-100 rounded-xl border border-slate-200">
          {other.map((a) => (
            <li key={a.id} className="px-3 py-2">
              <div className="flex items-center gap-3">
                <KindIcon kind={a.kind} />
                <a href={a.url} target="_blank" rel="noreferrer" className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium text-slate-800 hover:text-brand-700">{a.name}</span>
                  <span className="block text-[11px] text-slate-400">{fmtBytes(a.size)} · {a.uploaded_by_detail?.full_name ?? "Someone"} · {timeAgo(a.created_at)}</span>
                </a>
                <Actions a={a} />
              </div>
              <Caption a={a} />
            </li>
          ))}
        </ul>
      )}

      {attachments.length === 0 && !canUpload && <p className="py-4 text-center text-sm text-slate-400">No files.</p>}

      {canUpload && (
        <div className="space-y-2">
          <FileDrop files={files} onChange={setFiles} />
          {files.length > 0 && (
            <div className="flex flex-wrap gap-2">
              <input className="input h-9 flex-1" value={caption} onChange={(e) => setCaption(e.target.value)} placeholder="Describe what these show (optional)" />
              <button className="btn-primary h-9" disabled={upload.isPending} onClick={() => upload.mutate()}>
                <Upload size={15} /> {upload.isPending ? "Uploading…" : `Upload ${files.length}`}
              </button>
            </div>
          )}
        </div>
      )}

      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setPreview(null)}>
          <button className="absolute right-4 top-4 rounded-full bg-white/10 p-2 text-white hover:bg-white/20" aria-label="Close preview"><X size={20} /></button>
          <figure className="max-h-full max-w-5xl" onClick={(e) => e.stopPropagation()}>
            <img src={preview.url} alt={preview.caption || preview.name} className="max-h-[80vh] rounded-lg object-contain" />
            <figcaption className="mt-2 text-center text-sm text-white/80">{preview.name}{preview.caption && ` — ${preview.caption}`}</figcaption>
          </figure>
        </div>
      )}
    </div>
  );
}
