// CACHE_VERSION is replaced with a unique build id at build time (see the
// sw-version plugin in vite.config.ts). A new build yields a new cache name so
// the `activate` handler can purge every previous version's cache.
const CACHE_VERSION = "__BUILD_VERSION__";
const CACHE_NAME = `itransfer-${CACHE_VERSION}`;
// Only precache the app shell. Route-specific documents (e.g. /dashboard) are
// cached fresh on each successful navigation instead of being frozen here.
const PRECACHE_URLS = ["/"];

// The page for when there is no connection and no usable copy of the app. The
// build replaces this with a complete document (see src/offline/), kept inside
// this script so that it needs neither the network nor the cache.
const OFFLINE_PAGE = "__OFFLINE_PAGE__";

function offlinePage() {
  return new Response(OFFLINE_PAGE, {
    status: 503,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Frame-Options": "DENY",
      "Content-Security-Policy":
        "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}

// The saved shell is only useful together with the scripts and styles it loads;
// without them it would open as an empty page.
async function savedApp() {
  const shell = await caches.match("/");
  if (!shell) return null;
  const html = await shell.clone().text();
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map((match) => match[1]);
  const saved = await Promise.all(assets.map((url) => caches.match(url)));
  return saved.every(Boolean) ? shell : null;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;

  // Skip non-GET, API calls, and chrome-extension requests
  if (
    request.method !== "GET" ||
    request.url.includes("/api/") ||
    new URL(request.url).pathname.replace(/\/$/, "") === "/set-password" ||
    request.url.startsWith("chrome-extension://")
  ) {
    return;
  }

  // Navigation requests: network-first with a stale-while-revalidate shell.
  // Refresh the cached shell on every successful navigation so offline visits
  // don't get stuck on an old bundle reference.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            event.waitUntil(
              caches.open(CACHE_NAME).then((cache) => cache.put("/", clone))
            );
          }
          return response;
        })
        .catch(async () => (await savedApp().catch(() => null)) || offlinePage())
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then((response) => {
        // Cache successful responses for static assets
        if (response.ok && request.url.match(/\.(js|css|png|svg|woff2?)$/)) {
          const clone = response.clone();
          event.waitUntil(
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone))
          );
        }
        return response;
      })
      .catch(async () => {
        // Serve from cache as fallback
        const cached = await caches.match(request);
        if (cached) return cached;
        return new Response("Offline", { status: 503 });
      })
  );
});
