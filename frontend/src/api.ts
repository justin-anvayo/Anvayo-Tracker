// Small fetch wrapper: adds the JWT, refreshes it once on 401, throws ApiError with field errors.

const ACCESS = "tracker.access";
const REFRESH = "tracker.refresh";

export const tokens = {
  get access() {
    return localStorage.getItem(ACCESS);
  },
  get refresh() {
    return localStorage.getItem(REFRESH);
  },
  set(access: string, refresh?: string) {
    localStorage.setItem(ACCESS, access);
    if (refresh) localStorage.setItem(REFRESH, refresh);
  },
  clear() {
    localStorage.removeItem(ACCESS);
    localStorage.removeItem(REFRESH);
  },
};

export class ApiError extends Error {
  constructor(public status: number, public data: Record<string, unknown>) {
    super(ApiError.describe(data) || `Request failed (${status})`);
  }
  static describe(data: Record<string, unknown>): string {
    if (typeof data?.detail === "string") return data.detail;
    const first = Object.entries(data ?? {})[0];
    if (!first) return "";
    const [field, msg] = first;
    const text = Array.isArray(msg) ? msg.join(" ") : String(msg);
    return field === "non_field_errors" ? text : `${field}: ${text}`;
  }
  field(name: string): string | undefined {
    const v = this.data?.[name];
    return Array.isArray(v) ? v.join(" ") : (v as string | undefined);
  }
}

let refreshing: Promise<boolean> | null = null;

async function refreshAccess(): Promise<boolean> {
  if (!tokens.refresh) return false;
  refreshing ??= fetch("/api/auth/refresh/", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refresh: tokens.refresh }),
  })
    .then(async (r) => {
      if (!r.ok) return false;
      tokens.set((await r.json()).access);
      return true;
    })
    .finally(() => (refreshing = null));
  return refreshing;
}

export async function api<T = unknown>(path: string, options: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { json, ...init } = options;
  const send = () => {
    const headers = new Headers(init.headers);
    if (tokens.access) headers.set("Authorization", `Bearer ${tokens.access}`);
    if (json !== undefined) headers.set("Content-Type", "application/json");
    return fetch(path, { ...init, headers, body: json !== undefined ? JSON.stringify(json) : init.body });
  };

  let res = await send();
  if (res.status === 401 && (await refreshAccess())) res = await send();
  if (res.status === 401) {
    tokens.clear();
    window.dispatchEvent(new Event("auth:logout"));
  }
  if (!res.ok) {
    const data = await res.json().catch(() => ({}));
    throw new ApiError(res.status, data);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

/** Download a file (e.g. a CSV export) with the user's token; a plain <a href> would be unauthenticated. */
export async function download(path: string, fallbackName: string) {
  const send = () => fetch(path, { headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {} });
  let res = await send();
  if (res.status === 401 && (await refreshAccess())) res = await send();
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
  const name = res.headers.get("Content-Disposition")?.match(/filename="?([^";]+)"?/)?.[1] ?? fallbackName;
  const url = URL.createObjectURL(await res.blob());
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
