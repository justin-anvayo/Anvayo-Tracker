// Modern date picker: replaces <input type="date">. Value is an ISO date string ("2026-12-31") or "".
import { CalendarDays, ChevronLeft, ChevronRight, X } from "lucide-react";
import { KeyboardEvent, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

interface Props {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  clearable?: boolean;
  /** Show Today / Tomorrow / Next week shortcuts (useful for due dates). */
  shortcuts?: boolean;
  /** Paint the selected date red when it is in the past (overdue). */
  warnPast?: boolean;
  variant?: "input" | "ghost";
  /** Latest selectable date (ISO). */
  max?: string;
  /** Earliest selectable date (ISO). */
  min?: string;
  id?: string;
  required?: boolean;
  "aria-label"?: string;
}

const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTHS = Array.from({ length: 12 }, (_, i) => new Date(2000, i, 1).toLocaleDateString(undefined, { month: "short" }));

const toISO = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const fromISO = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
};
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const sameDay = (a: Date | null, b: Date | null) => !!a && !!b && toISO(a) === toISO(b);
const startOfToday = () => {
  const t = new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
};

function relative(d: Date) {
  const days = Math.round((d.getTime() - startOfToday().getTime()) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  if (days === -1) return "Yesterday";
  if (days > 1 && days < 7) return `In ${days} days`;
  if (days < -1 && days > -7) return `${-days} days ago`;
  return null;
}

export default function DatePicker({
  value, onChange, placeholder = "Pick a date", disabled, clearable = true, shortcuts, warnPast,
  variant = "input", id, required, max, min, ...rest
}: Props) {
  const allowed = (d: Date) => (!max || toISO(d) <= max) && (!min || toISO(d) >= min);
  const selected = value ? fromISO(value) : null;
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"days" | "months">("days");
  const [cursor, setCursor] = useState<Date>(selected ?? startOfToday()); // focused day
  const [pos, setPos] = useState<{ top: number; left: number; up: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const grid = useRef<HTMLDivElement>(null);

  const place = () => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const h = shortcuts ? 420 : 370;
    const up = window.innerHeight - r.bottom < h + 12 && r.top > h + 12;
    setPos({ top: up ? r.top - 6 : r.bottom + 6, left: Math.max(8, Math.min(r.left, window.innerWidth - 312)), up });
  };

  useLayoutEffect(() => {
    if (open) place();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    setCursor(selected ?? startOfToday());
    setView("days");
    setTimeout(() => grid.current?.focus(), 0);
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false);
    };
    const reposition = (e: Event) => !panel.current?.contains(e.target as Node) && place();
    document.addEventListener("mousedown", outside);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };
  const pick = (d: Date | null) => {
    if (d && !allowed(d)) return;
    onChange(d ? toISO(d) : "");
    close();
  };

  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const first = new Date(year, month, 1);
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i - first.getDay()));
  const today = startOfToday();
  const shiftMonth = (n: number) => setCursor((c) => {
    const d = new Date(c.getFullYear(), c.getMonth() + n, 1);
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
    return new Date(d.getFullYear(), d.getMonth(), Math.min(c.getDate(), last));
  });

  const onKey = (e: KeyboardEvent) => {
    const moves: Record<string, () => void> = {
      ArrowLeft: () => setCursor((c) => addDays(c, -1)),
      ArrowRight: () => setCursor((c) => addDays(c, 1)),
      ArrowUp: () => setCursor((c) => addDays(c, -7)),
      ArrowDown: () => setCursor((c) => addDays(c, 7)),
      PageUp: () => shiftMonth(-1),
      PageDown: () => shiftMonth(1),
      Home: () => setCursor((c) => addDays(c, -c.getDay())),
      End: () => setCursor((c) => addDays(c, 6 - c.getDay())),
      Enter: () => pick(cursor),
      " ": () => pick(cursor),
    };
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (view === "days" && moves[e.key]) { e.preventDefault(); moves[e.key](); }
  };

  const past = !!selected && warnPast && selected < today;
  const rel = selected ? relative(selected) : null;
  const base = variant === "input"
    ? "input flex items-center gap-2 text-left"
    : "-mx-2 flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm font-medium hover:bg-slate-100";

  return (
    <>
      <button ref={trigger} id={id} type="button" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} aria-label={rest["aria-label"]}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => { if (!open && (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ")) { e.preventDefault(); setOpen(true); } }}
        className={`${base} ${open ? "border-brand-500 ring-4 ring-brand-100" : ""} ${disabled ? "cursor-not-allowed opacity-70 hover:bg-transparent" : "cursor-pointer"}`}>
        <CalendarDays size={16} className={`shrink-0 ${past ? "text-red-500" : "text-slate-400"}`} />
        <span className={`min-w-0 flex-1 truncate ${selected ? (past ? "font-medium text-red-600" : "") : "text-slate-400"}`}>
          {selected ? selected.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : placeholder}
          {selected && (rel || past) && (
            <span className={`ml-1.5 text-xs ${past ? "text-red-500" : "text-slate-400"}`}>· {past && !rel ? "Overdue" : rel}</span>
          )}
        </span>
        {clearable && value && !disabled && (
          <span role="button" tabIndex={-1} aria-label="Clear date" onClick={(e) => { e.stopPropagation(); onChange(""); }}
            className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"><X size={14} /></span>
        )}
      </button>
      {required && <input tabIndex={-1} aria-hidden className="pointer-events-none absolute h-0 w-0 opacity-0" value={value} required onChange={() => {}} />}

      {open && pos && createPortal(
        <div ref={panel} role="dialog" aria-label="Choose date" onKeyDown={onKey}
          style={{ top: pos.top, left: pos.left, transform: pos.up ? "translateY(-100%)" : undefined }}
          className="fixed z-[100] w-[304px] animate-[dropdown-in_120ms_ease-out] overflow-hidden rounded-2xl border border-slate-200 bg-surface shadow-[0_16px_40px_-8px_rgb(15_23_42/0.3)]">
          {/* Header */}
          <div className="theme-fixed flex items-center justify-between bg-gradient-to-br from-brand-700 to-brand-900 px-4 pb-3 pt-4 text-white">
            <div>
              <p className="text-xs font-medium uppercase tracking-wider text-white/75">{selected ? "Selected" : "Select date"}</p>
              <p className="text-xl font-bold">
                {(selected ?? cursor).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })}
              </p>
            </div>
            <CalendarDays size={22} className="text-white/70" />
          </div>

          <div className="p-3">
            <div className="mb-2 flex items-center justify-between">
              <button type="button" onClick={() => setView((v) => (v === "days" ? "months" : "days"))}
                className="rounded-lg px-2 py-1 text-sm font-semibold text-slate-800 hover:bg-slate-100">
                {view === "days" ? cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" }) : year}
                <ChevronRight size={14} className={`ml-1 inline transition-transform ${view === "months" ? "rotate-90" : ""}`} />
              </button>
              <div className="flex gap-1">
                <button type="button" aria-label={view === "days" ? "Previous month" : "Previous year"}
                  onClick={() => (view === "days" ? shiftMonth(-1) : shiftMonth(-12))}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100"><ChevronLeft size={18} /></button>
                <button type="button" aria-label={view === "days" ? "Next month" : "Next year"}
                  onClick={() => (view === "days" ? shiftMonth(1) : shiftMonth(12))}
                  className="flex h-8 w-8 items-center justify-center rounded-full text-slate-600 hover:bg-slate-100"><ChevronRight size={18} /></button>
              </div>
            </div>

            {view === "days" ? (
              <div ref={grid} tabIndex={0} role="grid" aria-label={cursor.toLocaleDateString(undefined, { month: "long", year: "numeric" })} className="outline-none">
                <div className="grid grid-cols-7 text-center text-[11px] font-semibold uppercase text-slate-400">
                  {WEEKDAYS.map((d) => <span key={d} className="py-1.5">{d}</span>)}
                </div>
                <div className="grid grid-cols-7 gap-y-0.5">
                  {days.map((d) => {
                    const inMonth = d.getMonth() === month;
                    const isSel = sameDay(d, selected);
                    const isToday = sameDay(d, today);
                    const isCursor = sameDay(d, cursor);
                    return (
                      <button key={toISO(d)} type="button" tabIndex={-1} role="gridcell" aria-selected={isSel} disabled={!allowed(d)}
                        aria-label={d.toLocaleDateString(undefined, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}
                        onClick={() => pick(d)} onMouseEnter={() => setCursor(d)}
                        className={`mx-auto flex h-9 w-9 items-center justify-center rounded-full text-sm transition disabled:cursor-not-allowed disabled:opacity-30 disabled:hover:bg-transparent ${
                          isSel ? "bg-brand-600 font-semibold text-white shadow-md shadow-brand-600/30"
                            : isCursor ? "bg-brand-50 text-brand-700"
                            : inMonth ? "text-slate-700 hover:bg-slate-100" : "text-slate-300 hover:bg-slate-50"
                        } ${isToday && !isSel ? "font-bold text-brand-600 ring-1 ring-brand-300" : ""}`}>
                        {d.getDate()}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2 py-2">
                {MONTHS.map((m, i) => (
                  <button key={m} type="button" onClick={() => { setCursor(new Date(year, i, 1)); setView("days"); }}
                    className={`rounded-full py-2.5 text-sm font-medium transition ${
                      i === month ? "bg-brand-600 text-white" : "text-slate-700 hover:bg-slate-100"}`}>
                    {m}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1.5 border-t border-slate-100 px-3 py-2.5">
            {shortcuts ? (
              ([["Today", 0], ["Tomorrow", 1], ["Next week", 7]] as const).filter(([, n]) => allowed(addDays(today, n))).map(([label, n]) => (
                <button key={label} type="button" onClick={() => pick(addDays(today, n))}
                  className="chip cursor-pointer bg-slate-100 py-1 text-slate-700 hover:bg-brand-50 hover:text-brand-700">{label}</button>
              ))
            ) : (
              <button type="button" onClick={() => { setCursor(today); setView("days"); }}
                className="chip cursor-pointer bg-slate-100 py-1 text-slate-700 hover:bg-brand-50 hover:text-brand-700">Today</button>
            )}
            {clearable && value && (
              <button type="button" onClick={() => pick(null)} className="ml-auto text-xs font-semibold text-slate-500 hover:text-red-600">Clear</button>
            )}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
