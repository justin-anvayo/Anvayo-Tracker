import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Bell, BellRing, Lock, Mail, Monitor, Moon, Play, Send, Smartphone, Sun, Trash2, Volume2,
} from "lucide-react";
import { ReactNode, useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../api";
import { useAuth } from "../auth";
import { Switch } from "../components/controls";
import { CATEGORY_META, CATEGORY_ORDER } from "../components/notificationKit";
import { Skeleton } from "../components/ui";
import { playDing } from "../notifications";
import { currentSubscription, disablePush, enablePush, isIOS, pushState, type PushState } from "../push";
import { ThemePref, useTheme } from "../theme";
import type { NotificationChannels, NotificationPref } from "../types";
import { timeAgo } from "../util";

type Channel = "in_app" | "push" | "email";

const THEMES: { value: ThemePref; label: string; icon: ReactNode }[] = [
  { value: "light", label: "Light", icon: <Sun size={14} /> },
  { value: "dark", label: "Dark", icon: <Moon size={14} /> },
  { value: "system", label: "System", icon: <Monitor size={14} /> },
];

function Row({ icon, title, description, children }: { icon?: ReactNode; title: string; description: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-center gap-4 px-4 py-3">
      {icon && <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-brand-50 text-brand-600">{icon}</span>}
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-slate-800">{title}</p>
        <div className="text-xs text-slate-500">{description}</div>
      </div>
      {children}
    </div>
  );
}

const PUSH_TEXT: Record<PushState, string> = {
  on: "This browser gets notifications even when Anvayo Tracker is in the background or closed (while the browser and device are running).",
  off: "Turn on to get notifications on this browser when Anvayo Tracker isn't open in front of you.",
  denied: "Blocked for this site. Allow notifications in your browser's site settings (lock icon in the address bar), then reload.",
  unsupported: "This browser doesn't support push notifications.",
  "needs-install": "On iPhone and iPad, add Anvayo Tracker to your Home Screen (Share → Add to Home Screen) and open it from there to allow notifications (iOS 16.4+).",
  insecure: "Push needs a secure (https) connection. Ask your admin to serve Anvayo Tracker over https.",
};

export default function NotificationSettings() {
  const qc = useQueryClient();
  const { user } = useAuth();
  const { pref: theme, setPref: setTheme } = useTheme();
  const [endpoint, setEndpoint] = useState("");
  const [state, setState] = useState<PushState | null>(null);
  const [busy, setBusy] = useState(false);

  const refreshState = () => {
    pushState().then(setState).catch(() => setState("unsupported"));
    currentSubscription().then((s) => setEndpoint(s?.endpoint ?? "")).catch(() => {});
  };
  useEffect(refreshState, []);

  const chKey = ["notif-settings", endpoint];
  const { data: ch } = useQuery({
    queryKey: chKey,
    queryFn: () => api<NotificationChannels>(`/api/notifications/settings/${endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : ""}`),
  });
  const { data: prefs, isLoading } = useQuery({ queryKey: ["prefs"], queryFn: () => api<NotificationPref[]>("/api/notifications/preferences/") });

  const saveChannels = useMutation({
    mutationFn: (patch: Partial<NotificationChannels>) => api<NotificationChannels>(`/api/notifications/settings/${endpoint ? `?endpoint=${encodeURIComponent(endpoint)}` : ""}`, { method: "PATCH", json: patch }),
    onMutate: (patch) => { const prev = qc.getQueryData<NotificationChannels>(chKey); if (prev) qc.setQueryData(chKey, { ...prev, ...patch }); return { prev }; },
    onSuccess: (d) => qc.setQueryData(chKey, d),
    onError: (e, _v, ctx) => { qc.setQueryData(chKey, ctx?.prev); toast.error((e as Error).message); },
  });
  const savePrefs = useMutation({
    mutationFn: (next: NotificationPref[]) => api<NotificationPref[]>("/api/notifications/preferences/", { method: "PUT", json: next }),
    onMutate: async (next) => {
      await qc.cancelQueries({ queryKey: ["prefs"] });
      const prev = qc.getQueryData<NotificationPref[]>(["prefs"]);
      qc.setQueryData(["prefs"], next);
      return { prev };
    },
    onSuccess: (d) => { qc.setQueryData(["prefs"], d); toast.success("Preferences saved", { duration: 1200 }); },
    onError: (e, _v, ctx) => { qc.setQueryData(["prefs"], ctx?.prev); toast.error((e as Error).message); },
  });
  const removeDevice = useMutation({
    mutationFn: (id: number) => api(`/api/notifications/push/subscription/?id=${id}`, { method: "DELETE" }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["notif-settings"] }); refreshState(); },
  });
  const test = useMutation({
    mutationFn: (delay: number) => api<{ sent?: number; devices?: number; queued?: number }>("/api/notifications/push/test/", { method: "POST", json: { delay } }),
    onSuccess: (r, delay) => {
      if (delay) toast.success(`Test coming in ${delay} seconds. Minimise or close the browser now to check background delivery.`, { duration: 8000 });
      else if (r.sent) toast.success(`Sent to ${r.sent} of ${r.devices} device${r.devices === 1 ? "" : "s"}. It may take a few seconds.`);
      else toast.error("The push service didn't accept it. Try turning push off and on again on this browser.");
      setTimeout(() => qc.invalidateQueries({ queryKey: ["notif-settings"] }), (delay + 3) * 1000);
    },
    onError: (e) => toast.error((e as Error).message),
  });

  const turnOn = async () => {
    if (!ch?.vapid_public_key) return;
    setBusy(true);
    try {
      const s = await enablePush(ch.vapid_public_key);
      if (s === "on" && !ch.push) await saveChannels.mutateAsync({ push: true });
      if (s === "denied") toast.error("Notifications are blocked for this site in your browser settings.");
      if (s === "on") toast.success("Browser notifications are on for this device.");
    } catch (e) {
      toast.error((e as Error).message || "Couldn't turn on notifications.");
    } finally {
      setBusy(false);
      refreshState();
      qc.invalidateQueries({ queryKey: ["notif-settings"] });
    }
  };
  const turnOff = async () => {
    setBusy(true);
    await disablePush();
    setBusy(false);
    refreshState();
    qc.invalidateQueries({ queryKey: ["notif-settings"] });
  };

  const toggle = (event: string, key: Channel) => prefs && savePrefs.mutate(prefs.map((p) => (p.event === event ? { ...p, [key]: !p[key] } : p)));
  const setAll = (key: Channel, value: boolean) => prefs && savePrefs.mutate(prefs.map((p) => ({ ...p, [key]: p.important && key === "in_app" ? true : value })));
  const allOn = (key: Channel) => !!prefs?.every((p) => p[key]);
  const masterOff = (key: Channel) => ch && !ch[key];

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-slate-900">Settings</h1>
        <p className="text-sm text-slate-500">Appearance and how Anvayo Tracker keeps you in the loop.</p>
      </div>

      <section className="card overflow-hidden">
        <Row title="Theme" description="System follows your computer's setting.">
          <div role="radiogroup" aria-label="Theme" className="flex shrink-0 rounded-lg bg-slate-100 p-0.5">
            {THEMES.map((t) => {
              const on = theme === t.value;
              return (
                <button key={t.value} role="radio" aria-checked={on} onClick={() => setTheme(t.value)}
                  className={`flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-semibold transition ${on ? "bg-white text-brand-700 shadow-sm" : "text-slate-500 hover:text-slate-700"}`}>
                  {t.icon} {t.label}
                </button>
              );
            })}
          </div>
        </Row>
      </section>

      <section className="card divide-y divide-slate-100 overflow-hidden">
        <h2 className="px-4 py-3 text-sm font-semibold text-slate-800">How you're notified</h2>
        <Row icon={<Bell size={17} />} title="In the app" description="Bell, notification center and pop-ups while Anvayo Tracker is open. Important admin updates always show.">
          <Switch label="In-app notifications" checked={!!ch?.in_app} disabled={!ch} onChange={(v) => saveChannels.mutate({ in_app: v })} />
        </Row>
        <Row icon={<Volume2 size={17} />} title="Sound" description={<>A short chime for new notifications, in the app and on browser notifications.
          <button className="ml-1.5 inline-flex items-center gap-1 font-medium text-brand-600 hover:underline" onClick={playDing}><Play size={11} /> Preview</button></>}>
          <Switch label="Notification sounds" checked={!!ch?.sound} disabled={!ch} onChange={(v) => saveChannels.mutate({ sound: v })} />
        </Row>
        <div>
          <Row icon={<BellRing size={17} />} title="Browser push" description="Pop-up notifications from your browser when Anvayo Tracker is in the background, minimised or closed.">
            <Switch label="Browser push notifications" checked={!!ch?.push} disabled={!ch} onChange={(v) => saveChannels.mutate({ push: v })} />
          </Row>
          {ch && (
            <div className="mx-4 mb-3 rounded-xl bg-slate-50 p-3 ring-1 ring-slate-100">
              {!ch.push_available ? (
                <p className="text-xs text-slate-500">Browser push isn't configured on this server yet (VAPID keys). Ask your administrator.</p>
              ) : (
                <>
                  <div className="flex flex-wrap items-center gap-3">
                    <span className="flex min-w-0 flex-1 items-start gap-2 text-xs text-slate-600">
                      <span className={`mt-0.5 h-2 w-2 shrink-0 rounded-full ${state === "on" ? "bg-emerald-500" : state === "off" ? "bg-slate-300" : "bg-amber-500"}`} />
                      <span><b className="text-slate-800">This browser: {state === "on" ? "on" : state === "off" ? "off" : "not available"}</b><br />{state && PUSH_TEXT[state]}</span>
                    </span>
                    {state === "off" && <button className="btn-primary h-8 px-3 text-xs" disabled={busy} onClick={turnOn}>Turn on for this browser</button>}
                    {state === "on" && <>
                      <button className="btn-secondary h-8 px-3 text-xs" disabled={test.isPending} onClick={() => test.mutate(0)}><Send size={13} /> Test now</button>
                      <button className="btn-secondary h-8 px-3 text-xs" disabled={test.isPending} onClick={() => test.mutate(10)} title="Gives you time to minimise or close the browser">Test in 10 s</button>
                      <button className="btn-ghost h-8 px-3 text-xs" disabled={busy} onClick={turnOff}>Turn off here</button>
                    </>}
                  </div>
                  {!ch.push && state === "on" && <p className="mt-2 text-xs text-amber-700">Browser push is switched off above, so nothing will be pushed to your devices.</p>}
                  {ch.devices.length > 0 && (
                    <ul className="mt-3 divide-y divide-slate-200/70 border-t border-slate-200/70">
                      {ch.devices.map((d) => (
                        <li key={d.id} className="flex items-center gap-2.5 py-2 text-xs">
                          <Smartphone size={14} className="shrink-0 text-slate-400" />
                          <span className="min-w-0 flex-1">
                            <span className="font-medium text-slate-700">{d.label}</span>{d.is_this_device && <span className="ml-1.5 chip bg-brand-50 py-0 text-[10px] text-brand-700">This browser</span>}
                            <span className="block text-slate-500">
                              Added {timeAgo(d.created_at)}{d.last_success_at ? ` · last delivered ${timeAgo(d.last_success_at)}` : " · nothing delivered yet"}
                              {d.last_error && <span className="text-amber-700"> · last attempt failed</span>}
                            </span>
                          </span>
                          <button className="rounded-md p-1.5 text-slate-400 hover:bg-red-50 hover:text-red-600" title="Remove device" aria-label={`Remove ${d.label}`}
                            onClick={() => (d.is_this_device ? turnOff() : removeDevice.mutate(d.id))}><Trash2 size={14} /></button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-2 text-[11px] leading-relaxed text-slate-500">
                    Delivery depends on your browser and device: nothing arrives if notifications are blocked, the device is offline for more than 24 hours,
                    the browser is fully quit{isIOS() ? "" : " (on some systems)"}, or Do Not Disturb / Focus is on. Signing out turns push off on that browser.
                  </p>
                </>
              )}
            </div>
          )}
        </div>
        <Row icon={<Mail size={17} />} title="Email" description={<>To {user?.email}. Sent in the background; may take a minute.</>}>
          <Switch label="Email notifications" checked={!!ch?.email} disabled={!ch} onChange={(v) => saveChannels.mutate({ email: v })} />
        </Row>
      </section>

      <section className="card overflow-hidden">
        <div className="flex items-center gap-4 border-b border-slate-100 bg-slate-50/60 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500">
          <span className="mr-auto normal-case tracking-normal"><span className="text-sm font-semibold text-slate-800">What you're notified about</span></span>
          {([["in_app", "In app", <Bell key="b" size={12} />], ["push", "Push", <BellRing key="p" size={12} />], ["email", "Email", <Mail key="m" size={12} />]] as const).map(([k, label, icon]) => (
            <span key={k} className={`flex w-16 flex-col items-end gap-0.5 ${masterOff(k) ? "opacity-40" : ""}`} title={masterOff(k) ? `${label} is switched off above` : label}>
              <span className="flex items-center gap-1">{icon}{label}</span>
              <Switch size="sm" label={`All ${label}`} checked={allOn(k)} onChange={(v) => setAll(k, v)} disabled={!prefs} />
            </span>
          ))}
        </div>

        {isLoading && <div className="space-y-2 p-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-8" />)}</div>}

        {CATEGORY_ORDER.map((cat) => {
          const rows = prefs?.filter((p) => p.category === cat) ?? [];
          if (!rows.length) return null;
          return (
            <div key={cat}>
              <p className="flex items-center gap-1.5 px-4 pb-0.5 pt-3 text-[11px] font-bold uppercase tracking-wider text-brand-600">{CATEGORY_META[cat].icon(12)} {CATEGORY_META[cat].label}</p>
              <ul>
                {rows.map((p) => (
                  <li key={p.event} className="flex items-center gap-4 px-4 py-1.5 transition hover:bg-slate-50/70">
                    <span className="min-w-0 flex-1 truncate text-sm text-slate-800">
                      {p.label}
                      {p.important && <span className="ml-2 chip bg-red-50 py-0 text-[10px] font-bold uppercase text-red-700">Important</span>}
                    </span>
                    <span className={`flex w-16 justify-end ${masterOff("in_app") && !p.important ? "opacity-40" : ""}`}>
                      {p.important
                        ? <span title="Important updates always show in the app" className="flex h-5 w-9 items-center justify-center text-slate-400"><Lock size={13} /></span>
                        : <Switch size="sm" label={`${p.label} in app`} checked={p.in_app} onChange={() => toggle(p.event, "in_app")} />}
                    </span>
                    <span className={`flex w-16 justify-end ${masterOff("push") ? "opacity-40" : ""}`}><Switch size="sm" label={`${p.label} by push`} checked={p.push} onChange={() => toggle(p.event, "push")} /></span>
                    <span className={`flex w-16 justify-end ${masterOff("email") ? "opacity-40" : ""}`}><Switch size="sm" label={`${p.label} by email`} checked={p.email} onChange={() => toggle(p.event, "email")} /></span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
        <div className="h-2" />
      </section>
    </div>
  );
}
