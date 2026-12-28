/* ZMedico service worker: installability without caching clinical data.
   Navigations and APIs are network-first/network-only. Only immutable,
   content-hashed build assets and the public app icons may be cached. */
// v2: tenant hostnames now serve their own manifest/favicon; purge the
// platform-branded copies v1 cached on clinic origins.
const CACHE = "zmedico-shell-v2";
const STATIC_PATHS = new Set(["/manifest.webmanifest", "/icon.svg", "/favicon.ico"]);

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll([...STATIC_PATHS]))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isImmutableAsset = url.pathname.startsWith("/assets/");
  const isStaticShellFile = STATIC_PATHS.has(url.pathname);
  if (!isImmutableAsset && !isStaticShellFile) {
    // Documents, tenant branding and every same-origin API stay fresh.
    event.respondWith(fetch(request));
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => {
      const network = fetch(request).then((response) => {
        if (response.ok) {
          const copy = response.clone();
          void caches.open(CACHE).then((cache) => cache.put(request, copy));
        }
        return response;
      });
      return cached || network;
    }),
  );
});
