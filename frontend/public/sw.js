/* StayHaven service worker — minimal PWA support.
 *
 * Strategy:
 *  - App shell + manifest: precached at install.
 *  - Navigation requests: network-first (always try fresh HTML), fall back to
 *    the cached shell when offline.
 *  - Same-origin static assets (js/css/img/fonts): stale-while-revalidate.
 *  - Cross-origin requests (REST API, Socket.io, Stripe): NEVER intercepted.
 */
const CACHE_NAME = 'stayhaven-v1';
const SHELL_ASSETS = ['/', '/index.html', '/manifest.webmanifest', '/logo.png'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS))
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      // Remove old caches
      const names = await caches.keys();
      await Promise.all(
        names.filter((n) => n !== CACHE_NAME).map((n) => caches.delete(n))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only handle safe GET requests
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never touch cross-origin traffic (backend API, socket.io, payments, etc.)
  if (url.origin !== self.location.origin) return;

  // Skip browser extensions and non-http(s)
  if (!url.protocol.startsWith('http')) return;

  // Page navigations: network-first with cached-shell fallback (offline support)
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put('/index.html', copy));
          return response;
        })
        .catch(() => caches.match('/index.html'))
    );
    return;
  }

  // Same-origin static assets: cache-first, refresh in the background
  event.respondWith(
    caches.match(request).then((cached) => {
      const fetchPromise = fetch(request)
        .then((response) => {
          if (response && response.ok && response.type === 'basic') {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || fetchPromise;
    })
  );
});
