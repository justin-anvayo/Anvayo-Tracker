// Modern dropdown: replaces the browser's native <select>.
// Rendered in a portal so it is never clipped by cards or modals; keyboard and screen-reader friendly.
import { Check, ChevronDown, Search, X } from "lucide-react";
import { KeyboardEvent, ReactNode, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

export interface Option {
  value: string;
  label: string;
  icon?: ReactNode;
  hint?: string;
}

interface Props {
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  placeholder?: string;
  /** Shows a search box. Defaults to on when there are more than 7 options. */
  searchable?: boolean;
  /** Adds an "x" to reset to "" */
  clearable?: boolean;
  disabled?: boolean;
  /** "input" looks like a form field; "ghost" is borderless for inline editing. */
  variant?: "input" | "ghost";
  id?: string;
  "aria-label"?: string;
  className?: string;
  required?: boolean;
}

export default function Select({
  value, onChange, options, placeholder = "Select…", searchable, clearable, disabled,
  variant = "input", id, className = "", required, ...rest
}: Props) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ top: number; left: number; width: number; up: boolean } | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const listId = useId();

  const selected = options.find((o) => o.value === value);
  const withSearch = searchable ?? options.length > 7;
  const filtered = useMemo(
    () => (query ? options.filter((o) => `${o.label} ${o.hint ?? ""}`.toLowerCase().includes(query.toLowerCase())) : options),
    [options, query],
  );

  const place = () => {
    const r = trigger.current?.getBoundingClientRect();
    if (!r) return;
    const height = Math.min(320, filtered.length * 40 + (withSearch ? 56 : 0) + 12);
    const up = window.innerHeight - r.bottom < height + 12 && r.top > height + 12;
    setPos({ top: up ? r.top - 6 : r.bottom + 6, left: r.left, width: Math.max(r.width, 220), up });
  };

  useLayoutEffect(() => {
    if (open) place();
  }, [open, filtered.length]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, filtered.findIndex((o) => o.value === value)));
    setTimeout(() => (withSearch ? search.current : list.current)?.focus(), 0);
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !trigger.current?.contains(t)) setOpen(false);
    };
    const reposition = (e: Event) => {
      if (panel.current?.contains(e.target as Node)) return; // scrolling the list itself
      place();
    };
    document.addEventListener("mousedown", outside);
    window.addEventListener("scroll", reposition, true);
    window.addEventListener("resize", reposition);
    return () => {
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("scroll", reposition, true);
      window.removeEventListener("resize", reposition);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const close = () => {
    setOpen(false);
    setQuery("");
    trigger.current?.focus();
  };

  const choose = (o: Option) => {
    if (o.value !== value) onChange(o.value);
    close();
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(filtered.length - 1, a + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(filtered.length - 1); }
    else if (e.key === "Enter") { e.preventDefault(); if (filtered[active]) choose(filtered[active]); }
    else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); }
    else if (e.key === "Tab") setOpen(false);
  };

  const base = variant === "input"
    ? "input flex items-center gap-2 text-left"
    : "flex w-full items-center gap-2 rounded-lg px-2 py-1.5 -mx-2 text-left text-sm font-medium hover:bg-slate-100";

  return (
    <>
      <button
        ref={trigger} id={id} type="button" disabled={disabled}
        role="combobox" aria-haspopup="listbox" aria-expanded={open} aria-controls={listId} aria-label={rest["aria-label"]}
        onClick={() => (open ? close() : setOpen(true))}
        onKeyDown={(e) => {
          if (!open && ["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) { e.preventDefault(); setOpen(true); }
        }}
        className={`${base} ${open ? "border-brand-500 ring-4 ring-brand-100" : ""} ${disabled ? "cursor-not-allowed opacity-70 hover:bg-transparent" : "cursor-pointer"} ${className}`}
      >
        {selected?.icon && <span className="flex shrink-0 items-center">{selected.icon}</span>}
        <span className={`min-w-0 flex-1 truncate ${selected ? "" : "text-slate-400"}`}>{selected?.label ?? placeholder}</span>
        {clearable && value && !disabled ? (
          <span role="button" tabIndex={-1} aria-label="Clear" className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
            onClick={(e) => { e.stopPropagation(); onChange(""); }}>
            <X size={14} />
          </span>
        ) : null}
        {!disabled && <ChevronDown size={16} className={`shrink-0 text-slate-400 transition-transform ${open ? "rotate-180" : ""}`} />}
      </button>
      {/* Keeps native "required" validation working for forms */}
      {required && <input tabIndex={-1} aria-hidden className="pointer-events-none absolute h-0 w-0 opacity-0" value={value} required onChange={() => {}} />}

      {open && pos && createPortal(
        <div
          ref={panel}
          style={{ top: pos.top, left: Math.min(pos.left, window.innerWidth - pos.width - 8), width: pos.width, transform: pos.up ? "translateY(-100%)" : undefined }}
          className="fixed z-[100] origin-top animate-[dropdown-in_120ms_ease-out] overflow-hidden rounded-xl border border-slate-200 bg-surface shadow-[0_12px_32px_-8px_rgb(15_23_42/0.25)]"
          onKeyDown={onKey}
        >
          {withSearch && (
            <div className="relative border-b border-slate-100 p-2">
              <Search size={15} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-slate-400" />
              <input ref={search} value={query} onChange={(e) => { setQuery(e.target.value); setActive(0); }}
                placeholder="Search…" aria-label="Search options" aria-controls={listId}
                className="w-full rounded-lg bg-slate-50 py-2 pl-8 pr-3 text-sm outline-none focus:bg-surface focus:ring-2 focus:ring-brand-100" />
            </div>
          )}
          <ul ref={list} id={listId} role="listbox" tabIndex={-1} aria-activedescendant={`${listId}-${active}`}
            className="max-h-64 overflow-y-auto p-1.5 outline-none">
            {filtered.length === 0 && <li className="px-3 py-6 text-center text-sm text-slate-400">No matches</li>}
            {filtered.map((o, i) => {
              const isSel = o.value === value;
              return (
                <li key={o.value || "__empty"} id={`${listId}-${i}`} data-index={i} role="option" aria-selected={isSel}
                  onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => choose(o)}
                  className={`relative flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm transition-colors ${
                    i === active ? "bg-slate-100" : ""} ${isSel ? "font-semibold text-brand-700" : "text-slate-700"}`}>
                  {o.icon && <span className="flex shrink-0 items-center">{o.icon}</span>}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate">{o.label}</span>
                    {o.hint && <span className="block truncate text-xs font-normal text-slate-400">{o.hint}</span>}
                  </span>
                  {isSel && <Check size={16} className="shrink-0 text-brand-600" strokeWidth={2.5} />}
                </li>
              );
            })}
          </ul>
        </div>,
        document.body,
      )}
    </>
  );
}
