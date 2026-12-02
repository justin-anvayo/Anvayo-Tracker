// Browser push: service worker registration and the Web Push subscription for this browser.
// Works only in a secure context (https, or http://localhost) and where the browser supports it.
import { api } from "./api";

const FLAG = "tracker.push"; // "1" once someone enabled push on this browser

export type PushState = "unsupported" | "insecure" | "needs-install" | "denied" | "off" | "on";

export const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = () => window.matchMedia?.("(display-mode: standalone)").matches || (navigator as { standalone?: boolean }).standalone === true;

export function pushSupported() {
  return "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
}

let reg: Promise<ServiceWorkerRegistration> | null = null;
export function registerWorker() {
  if (!("serviceWorker" in navigator) || !window.isSecureContext) return null;
  reg ??= navigator.serviceWorker.register("/sw.js");
  return reg;
}

export async function currentSubscription(): Promise<PushSubscription | null> {
  const r = registerWorker();
  if (!r || !pushSupported()) return null;
  return (await r).pushManager.getSubscription();
}

export async function pushState(): Promise<PushState> {
  if (!window.isSecureContext) return "insecure";
  if (!pushSupported()) return isIOS() && !standalone() ? "needs-install" : "unsupported";
  if (Notification.permission === "denied") return "denied";
  return Notification.permission === "granted" && (await currentSubscription()) ? "on" : "off";
}

function keyBytes(base64url: string) {
  const b64 = (base64url + "=".repeat((4 - (base64url.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
}

function sameKey(sub: PushSubscription, key: Uint8Array) {
  const k = sub.options.applicationServerKey;
  if (!k) return false;
  const a = new Uint8Array(k);
  return a.length === key.length && a.every((v, i) => v === key[i]);
}

async function save(sub: PushSubscription) {
  const j = sub.toJSON();
  await api("/api/notifications/push/subscription/", {
    method: "POST",
    json: { endpoint: j.endpoint, p256dh: j.keys?.p256dh, auth: j.keys?.auth, user_agent: navigator.userAgent.slice(0, 300) },
  });
}

/** Ask permission (must run from a click) and subscribe this browser. */
export async function enablePush(vapidKey: string): Promise<PushState> {
  const permission = await Notification.requestPermission();
  if (permission !== "granted") return permission === "denied" ? "denied" : "off";
  const r = await registerWorker()!;
  const key = keyBytes(vapidKey);
  let sub = await r.pushManager.getSubscription();
  if (sub && !sameKey(sub, key)) {
    await sub.unsubscribe();
    sub = null;
  }
  sub ??= await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await save(sub);
  try { localStorage.setItem(FLAG, "1"); } catch { /* optional */ }
  return "on";
}

/** Stop push on this browser (and forget it on the server). */
export async function disablePush() {
  const sub = await currentSubscription();
  try { localStorage.removeItem(FLAG); } catch { /* optional */ }
  if (!sub) return;
  await api("/api/notifications/push/subscription/", { method: "DELETE", json: { endpoint: sub.endpoint } }).catch(() => {});
  await sub.unsubscribe().catch(() => {});
}

/**
 * On every app start: re-register this browser's subscription for whoever is signed in. This repairs
 * subscriptions the browser rotated while Tracker was closed, and moves a shared browser to the new user.
 */
export async function syncPush(vapidKey: string) {
  try {
    if (!pushSupported() || !window.isSecureContext || Notification.permission !== "granted" || !vapidKey) return;
    if (localStorage.getItem(FLAG) !== "1") return;
    const r = await registerWorker()!;
    const key = keyBytes(vapidKey);
    let sub = await r.pushManager.getSubscription();
    if (sub && !sameKey(sub, key)) {
      await sub.unsubscribe();
      sub = null;
    }
    sub ??= await r.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
    await save(sub);
  } catch {
    /* push is best effort */
  }
}
