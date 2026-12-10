const prefix = 'codex-meter-offline-';
// Bump when offline.html changes so waiting workers keep their own fallback.
const version = prefix + '1';
const entry = new URL(self.registration.scope);
const offlinePage = new URL('offline.html', entry).href;

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(version);
    await cache.add(new Request(offlinePage, {cache:'reload', credentials:'omit', redirect:'error'}));
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== version) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET' || request.mode !== 'navigate') return;
  const url = new URL(request.url);
  if (url.origin !== entry.origin || url.pathname !== entry.pathname || url.search) return;
  // Only a network failure on the app entry falls back. API requests, session
  // data, and valid HTTP error responses stay on their normal network path.
  event.respondWith((async () => {
    try {
      return await fetch(request);
    } catch {
      const cache = await caches.open(version);
      return await cache.match(offlinePage) || Response.error();
    }
  })());
});
