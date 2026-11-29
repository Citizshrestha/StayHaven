/* StayHaven service worker — minimal PWA support.
 *
 * Strategy:
 *  - App shell + manifest: precached at install (each asset cached
 *    individually so one failed asset can't break the whole precache).
 *  - Navigation requests: network-first (always try fresh HTML), fall back to
 *    the cached shell when offline, and finally to a minimal offline page —
 *    respondWith() must NEVER resolve with undefined.
 *  - Same-origin static assets (js/css/img/fonts): cache-first, refresh in
 *    the background.
 *  - Cross-origin requests (REST API, Socket.io, payment pages): NEVER intercepted.
 */
const CACHE_NAME = 'stayhaven-v3';
const SHELL_ASSETS = ['/', '/index.html', '/manifest.webmanifest', '/logo.png'];

self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      // Cache individually — addAll() is all-or-nothing and a single failed
      // asset would leave the shell empty (causing undefined respondWith).
      await Promise.all(
        SHELL_ASSETS.map((asset) =>
          cache.add(new Request(asset, { cache: 'reload' })).catch(() => {})
        )
      );
    })()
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

/** Offline page so respondWith always gets a valid Response */
const OFFLINE_HTML = `<!doctype html><html><head><meta charset="utf-8">
<title>StayHaven — Offline</title>
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>body{font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;background:#0f172a;color:#fff}
div{text-align:center;padding:24px}h1{font-size:20px}p{opacity:.7;font-size:14px}</style></head>
<body><div><h1>You're offline</h1><p>Reconnect and reload to use StayHaven.</p></div></body></html>`;

function offlineResponse() {
  return new Response(OFFLINE_HTML, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // Only handle safe GET requests
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // Never touch cross-origin traffic (backend API, socket.io, payments, etc.)
  if (url.origin !== self.location.origin) return;

  // Never cache same-origin API, WebSocket, or health endpoints (e.g. Docker/Nginx reverse proxy)
  if (
    url.pathname === '/api' ||
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/socket.io/') ||
    url.pathname.startsWith('/health')
  ) {
    return;
  }

  // Skip browser extensions and non-http(s)
  if (!url.protocol.startsWith('http')) return;

  // Page navigations: network-first with cached-shell fallback (offline support)
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response && response.ok) {
            const copy = response.clone();
            caches
              .open(CACHE_NAME)
              .then((cache) => cache.put('/index.html', copy))
              .catch(() => {});
          }
          return response;
        })
        .catch(async () => {
          const cached =
            (await caches.match('/index.html')) || (await caches.match('/'));
          return cached || offlineResponse();
        })
    );
    return;
  }

  // Same-origin static assets: cache-first, refresh in the background
  event.respondWith(
    (async () => {
      const cached = await caches.match(request);
      if (cached) {
        // Refresh in the background
        fetch(request)
          .then((response) => {
            if (response && response.ok && response.type === 'basic') {
              const copy = response.clone();
              caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(request, copy))
                .catch(() => {});
            }
          })
          .catch(() => {});
        return cached;
      }
      try {
        const response = await fetch(request);
        if (response && response.ok && response.type === 'basic') {
          const copy = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(request, copy))
            .catch(() => {});
        }
        return response;
      } catch {
        return new Response('', { status: 504, statusText: 'Offline' });
      }
    })()
  );
});
