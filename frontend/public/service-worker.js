const CACHE_NAME = "signalstack-static-v2";

const STATIC_ASSETS = [
  "/",
  "/manifest.webmanifest",
  "/signalstack-icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png"
];

// Install: precache the application shell and static PWA assets.
// Intentionally avoid skipWaiting() so open tabs are not disrupted mid-session.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS);
    })
  );
});

// Activate: remove obsolete SignalStack caches.
// Intentionally avoid clients.claim() so existing tabs keep consistent assets.
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter(
            (name) =>
              name.startsWith("signalstack-static-") &&
              name !== CACHE_NAME
          )
          .map((name) => caches.delete(name))
      );
    })
  );
});

// Fetch: network-first for navigation, cache-first for static assets.
self.addEventListener("fetch", (event) => {
  const request = event.request;
  const url = new URL(request.url);

  // Only handle same-origin GET requests.
  if (
    request.method !== "GET" ||
    url.origin !== self.location.origin
  ) {
    return;
  }

  // Never intercept API calls or Socket.IO requests.
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/socket.io/")
  ) {
    return;
  }

  // Navigation requests: network-first, falling back to cached "/" app shell.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (url.pathname === "/" && response.ok) {
            const responseClone = response.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put("/", responseClone);
            });
          }
          return response;
        })
        .catch(() => {
          return caches.match("/");
        })
    );
    return;
  }

  // Static assets: cache-first, saving successful responses into the current cache.
  const isStaticAsset =
    url.pathname.startsWith("/assets/") ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname === "/signalstack-icon.svg";

  if (!isStaticAsset) {
    return;
  }

  event.respondWith(
    caches.match(request).then((cachedResponse) => {
      if (cachedResponse) {
        return cachedResponse;
      }

      return fetch(request).then((response) => {
        if (!response.ok || response.type !== "basic") {
          return response;
        }

        const responseClone = response.clone();
        caches.open(CACHE_NAME).then((cache) => {
          cache.put(request, responseClone);
        });

        return response;
      });
    })
  );
});
