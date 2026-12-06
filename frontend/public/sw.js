// Red Peppa service worker — PWA installability + Web Push notifications.
// Network-first for everything (it's a live chat app, never serve stale data).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  e.respondWith(fetch(e.request).catch(() => Response.error()));
});

// Server-sent push: show a system notification even when the app is closed.
self.addEventListener("push", (e) => {
  let payload = {};
  try {
    payload = e.data ? e.data.json() : {};
  } catch {
    payload = { body: e.data ? e.data.text() : "" };
  }
  e.waitUntil(
    self.registration.showNotification(payload.title || "Red Peppa", {
      body: payload.body || "New message",
      icon: "/icon-192.png",
      badge: "/icon-192.png",
      tag: payload.tag || "redpeppa",
      renotify: true,
      vibrate: [200, 100, 200],
      data: { chat: payload.chat || "group" },
    })
  );
});

// Tapping a notification focuses the app (or opens it).
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil(
    clients
      .matchAll({ type: "window", includeUncontrolled: true })
      .then((wins) => {
        for (const w of wins) {
          if ("focus" in w) return w.focus();
        }
        return clients.openWindow("/");
      })
  );
});
