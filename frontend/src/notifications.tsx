// Live notifications: one WebSocket per tab, auto-reconnect, toast + sound on arrival.
// Each tab tells the server whether it is visible and focused ("presence"); while one is, the server
// skips the browser push because the toast already shows it. Push itself is handled by /sw.js.
import { createContext, ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { toast } from "sonner";
import { api, tokens } from "./api";
import { useAuth } from "./auth";
import { currentSubscription, registerWorker, syncPush } from "./push";
import type { AppNotification, NotificationChannels, Page } from "./types";

interface NotificationState {
  unread: number;
  recent: AppNotification[];
  connected: boolean;
  markRead: (id: number) => Promise<void>;
  markAllRead: () => Promise<void>;
  reload: () => Promise<void>;
}

const Ctx = createContext<NotificationState | null>(null);

export function playDing() {
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.08, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.3);
    osc.connect(gain).connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + 0.3);
  } catch {
    /* sound is optional */
  }
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [unread, setUnread] = useState(0);
  const [recent, setRecent] = useState<AppNotification[]>([]);
  const [connected, setConnected] = useState(false);
  const navRef = useRef(navigate);
  navRef.current = navigate;

  const reload = useCallback(async () => {
    const page = await api<Page<AppNotification>>("/api/notifications/?page_size=10");
    setRecent(page.results.slice(0, 10));
  }, []);

  useEffect(() => {
    if (!user) return;
    reload().catch(() => {});

    // Browser push: keep this browser's subscription registered for the signed-in person.
    let sound = true;
    api<NotificationChannels>("/api/notifications/settings/").then((c) => {
      sound = c.sound;
      if (c.push_available) syncPush(c.vapid_public_key);
    }).catch(() => {});
    registerWorker()?.catch(() => {});

    // Opened from a push notification while Tracker was closed: mark that notification read.
    const params = new URLSearchParams(location.search);
    const fromPush = params.get("notif");
    if (fromPush) {
      api(`/api/notifications/${fromPush}/read/`, { method: "POST" }).catch(() => {});
      params.delete("notif");
      history.replaceState(null, "", location.pathname + (params.size ? `?${params}` : "") + location.hash);
    }

    const onWorkerMessage = (e: MessageEvent) => {
      if (e.data?.type === "tracker:open") {
        navRef.current(e.data.url);
        if (e.data.id) api(`/api/notifications/${e.data.id}/read/`, { method: "POST" }).then(reload).catch(() => {});
      }
      if (e.data?.type === "tracker:push") reload().catch(() => {});
    };
    navigator.serviceWorker?.addEventListener("message", onWorkerMessage);

    let ws: WebSocket | null = null;
    let retry: number | undefined;
    let attempts = 0;
    let closed = false;

    const connect = () => {
      const proto = location.protocol === "https:" ? "wss" : "ws";
      ws = new WebSocket(`${proto}://${location.host}/ws/notifications/?token=${tokens.access}`);
      ws.onopen = () => {
        attempts = 0;
        setConnected(true);
        sendPresence();
      };
      ws.onmessage = (e) => {
        const msg = JSON.parse(e.data);
        if (msg.type === "unread_count") setUnread(msg.count);
        if (msg.type === "notification") {
          const n: AppNotification = msg.notification;
          setRecent((prev) => [n, ...prev.filter((p) => p.id !== n.id)].slice(0, 10));
          setUnread((c) => c + 1);
          sound = msg.sound ?? sound;
          if (sound && !document.hidden) playDing();
          toast(n.title, {
            description: n.message || (n.actor_name ? `from ${n.actor_name}` : undefined),
            action: n.link ? { label: "Open", onClick: () => navRef.current(n.link) } : undefined,
            duration: n.important ? 15000 : undefined,
          });
          // No push on this browser: fall back to a page notification while the tab is in the background.
          if (document.hidden && "Notification" in window && Notification.permission === "granted") {
            currentSubscription().then((sub) => {
              if (!sub) new window.Notification(n.title, { body: n.message, tag: `tracker-${n.id}`, icon: "/icon-192.png", silent: !sound });
            }).catch(() => {});
          }
        }
      };
      ws.onclose = (e) => {
        setConnected(false);
        if (closed) return;
        // 4401 = token rejected: try once after a refresh-triggering API call
        if (e.code === 4401) api("/api/auth/me/").catch(() => {});
        attempts += 1;
        retry = window.setTimeout(connect, Math.min(30000, 1000 * 2 ** attempts));
      };
    };
    // Presence: visible and focused = the person is looking at Tracker.
    const present = () => document.visibilityState === "visible" && document.hasFocus();
    function sendPresence() {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "presence", visible: present() }));
    }
    const heartbeat = window.setInterval(() => present() && sendPresence(), 20000);
    window.addEventListener("focus", sendPresence);
    window.addEventListener("blur", sendPresence);
    document.addEventListener("visibilitychange", sendPresence);
    window.addEventListener("pagehide", sendPresence);

    connect();

    return () => {
      closed = true;
      window.clearTimeout(retry);
      window.clearInterval(heartbeat);
      window.removeEventListener("focus", sendPresence);
      window.removeEventListener("blur", sendPresence);
      document.removeEventListener("visibilitychange", sendPresence);
      window.removeEventListener("pagehide", sendPresence);
      navigator.serviceWorker?.removeEventListener("message", onWorkerMessage);
      ws?.close();
    };
  }, [user, reload]);

  const markRead = async (id: number) => {
    const target = recent.find((n) => n.id === id);
    if (target?.is_read) return;
    await api(`/api/notifications/${id}/read/`, { method: "POST" });
    setRecent((prev) => prev.map((n) => (n.id === id ? { ...n, is_read: true } : n)));
  };

  const markAllRead = async () => {
    await api("/api/notifications/read-all/", { method: "POST" });
    setRecent((prev) => prev.map((n) => ({ ...n, is_read: true })));
    setUnread(0);
  };

  return (
    <Ctx.Provider value={{ unread, recent, connected, markRead, markAllRead, reload }}>{children}</Ctx.Provider>
  );
}

export function useNotifications() {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useNotifications must be used inside NotificationProvider");
  return ctx;
}
