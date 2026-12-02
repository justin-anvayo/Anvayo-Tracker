// Duration and week helpers for time tracking.

/** "1h 30m", "1.5h", "1.5", "90m", "1:30" → minutes. Returns null if it can't be read. */
export function parseDuration(input: string): number | null {
  const s = input.trim().toLowerCase();
  if (!s) return null;
  const colon = s.match(/^(\d+):(\d{1,2})$/);
  if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
  const hm = s.match(/^(?:(\d+(?:\.\d+)?)\s*h)?\s*(?:(\d+)\s*m)?$/);
  if (hm && (hm[1] || hm[2])) return Math.round(Number(hm[1] ?? 0) * 60 + Number(hm[2] ?? 0));
  if (/^\d+(\.\d+)?$/.test(s)) return Math.round(Number(s) * 60); // bare number = hours
  return null;
}

export function fmtMinutes(min: number, compact = false): string {
  if (!min) return compact ? "–" : "0h";
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (!h) return `${m}m`;
  return m ? `${h}h ${m}m` : `${h}h`;
}

export const toISODate = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export const fromISODate = (s: string) => {
  const [y, m, d] = s.split("-").map(Number);
  return new Date(y, m - 1, d);
};

export const addDaysISO = (s: string, n: number) => {
  const d = fromISODate(s);
  d.setDate(d.getDate() + n);
  return toISODate(d);
};

/** Monday of the week containing the date. */
export function weekStartISO(s: string = toISODate(new Date())) {
  const d = fromISODate(s);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return toISODate(d);
}

export const todayISO = () => toISODate(new Date());

export function weekLabel(start: string) {
  const a = fromISODate(start);
  const b = fromISODate(addDaysISO(start, 6));
  const sameMonth = a.getMonth() === b.getMonth();
  return `${a.getDate()}${sameMonth ? "" : " " + a.toLocaleDateString(undefined, { month: "short" })} – ${b.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })}`;
}

export function downloadCSV(filename: string, rows: (string | number | null | undefined)[][]) {
  const esc = (v: string | number | null | undefined) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const blob = new Blob([rows.map((r) => r.map(esc).join(",")).join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
  URL.revokeObjectURL(a.href);
}
