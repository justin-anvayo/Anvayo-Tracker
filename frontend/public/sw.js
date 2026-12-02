/* Tracker service worker: shows browser push notifications and opens the right page when one is clicked.
 *
 * The browser wakes this worker when a push arrives, even if no Tracker tab is open, as long as the
 * browser itself is running (on macOS/Windows some browsers keep running in the background after the
 * last window closes; on Android the system delivers it; on iOS only for Tracker added to the Home Screen).
 * It does no caching: Tracker is not an offline app.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = { title: "Anvayo Tracker", body: event.data ? event.data.text() : "" };
  }
  event.waitUntil(
    (async () => {
      if (typeof data.unread === "number" && "setAppBadge" in self.navigator) {
        try {
          data.unread ? await self.navigator.setAppBadge(data.unread) : await self.navigator.clearAppBadge();
        } catch {
          /* badges are optional */
        }
      }
      // Every push must show a notification: browsers penalise or block sites that push silently.
      await self.registration.showNotification(data.title || "Anvayo Tracker", {
        body: data.body || "",
        tag: data.tag || undefined,
        icon: "/icon-192.png",
        badge: "/badge-96.png",
        timestamp: Date.now(),
        silent: !!data.silent,
        requireInteraction: !!data.important,
        data: { url: data.url || "/notifications", id: data.id || null },
      });
      // Let any open (background) tabs refresh their list and unread count.
      const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      tabs.forEach((tab) => tab.postMessage({ type: "tracker:push", id: data.id || null }));
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { url = "/notifications", id = null } = event.notification.data || {};
  event.waitUntil(
    (async () => {
      const tabs = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const tab = tabs.find((t) => new URL(t.url).origin === self.location.origin);
      if (tab) {
        // Navigate inside the running app (keeps its state and login), then bring it to the front.
        tab.postMessage({ type: "tracker:open", url, id });
        return tab.focus();
      }
      const target = new URL(url, self.location.origin);
      if (id) target.searchParams.set("notif", String(id)); // the app marks it read when it loads
      return self.clients.openWindow(target.href);
    })(),
  );
});
