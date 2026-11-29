// Minimal service worker — makes Red Peppa installable as a PWA.
// Network-first for everything (it's a live chat app, never serve stale data).
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  e.respondWith(fetch(e.request));
});
