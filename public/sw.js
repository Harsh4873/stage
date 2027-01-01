const CACHE = 'stage-shell-v2';

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res.ok && (url.pathname.startsWith('/stage/') || url.pathname === '/stage')) {
          const copy = res.clone();
          caches.open(CACHE).then(async (cache) => {
            await cache.put(req, copy);
            const keys = await cache.keys();
            if (keys.length > 60) {
              await Promise.all(keys.slice(0, keys.length - 60).map((k) => cache.delete(k)));
            }
          }).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req))
  );
});
