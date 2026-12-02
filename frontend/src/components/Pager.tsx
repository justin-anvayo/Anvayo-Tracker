import { ChevronLeft, ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";

export const PAGE_SIZES = [10, 25, 50] as const;
const KEY = "tracker.pageSize";

/** Rows per page: 10 by default; a person's choice is remembered on this browser. */
export function usePageSize(): [number, (n: number) => void] {
  const [size, setSize] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(KEY));
      return (PAGE_SIZES as readonly number[]).includes(saved) ? saved : 10;
    } catch {
      return 10;
    }
  });
  const set = (n: number) => {
    setSize(n);
    try { localStorage.setItem(KEY, String(n)); } catch { /* private mode: just not remembered */ }
  };
  return [size, set];
}

const singular = (noun: string) => (noun === "people" ? "person" : noun.replace(/s$/, ""));

/** Numbered pages with first/last always reachable: 1 … 4 5 6 … 12 */
function pageList(page: number, pages: number): (number | "…")[] {
  if (pages <= 7) return Array.from({ length: pages }, (_, i) => i + 1);
  const around = [page - 1, page, page + 1].filter((p) => p > 1 && p < pages);
  const out: (number | "…")[] = [1];
  if (around[0] > 2) out.push("…");
  out.push(...around);
  if (around[around.length - 1] < pages - 1) out.push("…");
  out.push(pages);
  return out;
}

export function Pager({ page, size, count, onPage, onSize, noun = "items", bare = false }: {
  page: number; size: number; count: number; onPage: (p: number) => void; onSize: (n: number) => void; noun?: string;
  /** Under a card grid instead of inside a table card: no divider line. */
  bare?: boolean;
}) {
  const pages = Math.max(1, Math.ceil(count / size));
  // The list shrank under us (items deleted, filters elsewhere): step back to the last real page.
  useEffect(() => { if (count && page > pages) onPage(pages); }, [count, page, pages, onPage]);
  if (!count) return null;
  const first = (page - 1) * size + 1;
  const last = Math.min(page * size, count);
  const btn = "flex h-8 min-w-8 items-center justify-center rounded-lg px-2 text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40";
  return (
    <div className={`flex flex-wrap items-center justify-between gap-3 text-sm text-slate-600 ${bare ? "mt-5 px-1" : "border-t border-slate-100 px-4 py-3"}`}>
      <div className="flex items-center gap-3">
        <span>Showing <b className="text-slate-800">{first}–{last}</b> of <b className="text-slate-800">{count}</b> {count === 1 ? singular(noun) : noun}</span>
        <label className="flex items-center gap-1.5 text-slate-500">
          <span className="hidden sm:inline">Per page</span>
          <select aria-label="Rows per page" value={size} onChange={(e) => onSize(Number(e.target.value))}
            className="h-8 rounded-lg border border-slate-200 bg-surface px-2 text-sm text-slate-700">
            {PAGE_SIZES.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </label>
      </div>
      {pages > 1 && (
        <nav aria-label="Pages" className="flex items-center gap-1">
          <button className={`${btn} text-slate-600 hover:bg-slate-100`} disabled={page <= 1} onClick={() => onPage(page - 1)} aria-label="Previous page">
            <ChevronLeft size={16} />
          </button>
          {pageList(page, pages).map((p, i) => p === "…"
            ? <span key={`gap${i}`} className="px-1 text-slate-400">…</span>
            : (
              <button key={p} onClick={() => onPage(p)} aria-current={p === page ? "page" : undefined}
                className={`${btn} ${p === page ? "bg-brand-600 text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"}`}>{p}</button>
            ))}
          <button className={`${btn} text-slate-600 hover:bg-slate-100`} disabled={page >= pages} onClick={() => onPage(page + 1)} aria-label="Next page">
            <ChevronRight size={16} />
          </button>
        </nav>
      )}
    </div>
  );
}

type PagerProps = { page: number; size: number; count: number; onPage: (p: number) => void; onSize: (n: number) => void };

/**
 * Paging done by the server: add `page` and `page_size` to the request, then render
 * <Pager {...pager(data?.count)} />. Goes back to page 1 whenever `resetKey` (the filters) changes.
 */
export function useServerPages(resetKey: unknown) {
  const [size, setSize] = usePageSize();
  const [page, setPage] = useState(1);
  const key = JSON.stringify(resetKey);
  useEffect(() => setPage(1), [key]);
  return {
    page, size,
    params: `page=${page}&page_size=${size}`,
    pager: (count = 0): PagerProps => ({ page, size, count, onPage: setPage, onSize: (n) => { setSize(n); setPage(1); } }),
  };
}

/** Paging a list that is already in the browser (small lists the API returns whole, report rows). */
export function useClientPages<T>(rows: T[] | undefined, resetKey?: unknown) {
  const [size, setSize] = usePageSize();
  const [page, setPage] = useState(1);
  const key = JSON.stringify(resetKey ?? null);
  useEffect(() => setPage(1), [key]);
  const count = rows?.length ?? 0;
  const current = Math.min(page, Math.max(1, Math.ceil(count / size)));
  return {
    rows: rows?.slice((current - 1) * size, current * size),
    pager: { page: current, size, count, onPage: setPage, onSize: (n: number) => { setSize(n); setPage(1); } } as PagerProps,
  };
}
