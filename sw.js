// Service Worker: hält die App-Hülle offline verfügbar. Netz zuerst, damit Updates sofort ankommen. /api/* wird nie gecacht.
const CACHE = 'iris-lens-v1';
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => e.waitUntil((async () => { for (const k of await caches.keys()) if (k !== CACHE) await caches.delete(k); await self.clients.claim(); })()));
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || u.pathname.startsWith('/api/')) return;
  e.respondWith((async () => {
    try { const r = await fetch(e.request); if (r.ok) { const c = await caches.open(CACHE); c.put(e.request, r.clone()); } return r; }
    catch (_) { return (await caches.match(e.request)) || (e.request.mode === 'navigate' ? await caches.match('/index.html') || await caches.match('/') : Response.error()); }
  })());
});
