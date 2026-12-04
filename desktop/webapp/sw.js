// Service worker of the Monolith web app: the browser build, installed on a phone's home screen
// (`npm run build:webapp`). It keeps the app's own files so the app starts without a connection.
// Notes are not its business: they live in IndexedDB and on the sync server, and requests to
// other origins (the sync server) pass through untouched.
//
// BUILD and FILES are written in front of this file by the build (vite.config.ts): a new build is
// a new worker, which fetches that build's files whole and takes over the next time the app is
// opened from closed. (No skipWaiting: a page that is open keeps the files it started with.)
const CACHE = `monolith-shell-${BUILD}`;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    // The page, then every file of this build. One that fails to download does not stop the rest:
    // it is fetched and kept the first time it is asked for.
    await cache.add(new Request('./', { cache: 'reload' })).catch(() => {});
    await Promise.all(FILES.map((file) => cache.add(new Request(file, { cache: 'reload' })).catch(() => {})));
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) {
      if (key.startsWith('monolith-shell-') && key !== CACHE) await caches.delete(key);
    }
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  if (new URL(req.url).origin !== self.location.origin) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    if (req.mode === 'navigate') {
      // The page: from the network when there is one (so a new build shows up), else the kept copy.
      try {
        const fresh = await fetch(req);
        if (fresh.ok) await cache.put('./', fresh.clone());
        return fresh;
      } catch {
        return (await cache.match('./')) || Response.error();
      }
    }
    // Everything else is named after its content and never changes: the kept copy first.
    const kept = await cache.match(req);
    if (kept) return kept;
    const fresh = await fetch(req);
    if (fresh.ok && fresh.type === 'basic') await cache.put(req, fresh.clone());
    return fresh;
  })());
});
