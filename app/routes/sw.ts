/**
 * Bump CACHE_NAME / ASSETS_CACHE whenever the service worker behaviour changes:
 * the offline HTML is only refreshed when the SW script bytes change, so an
 * unchanged version keeps serving the old cached shell forever.
 */
export function loader() {
  const body = `importScripts("/push-sw.js");

const CACHE_NAME = "cfbbs-shell-v2";
const ASSETS_CACHE = "cfbbs-assets-v2";
const OFFLINE_URL = "/offline";

// The offline shell MUST be fetched without credentials.
//
// \`cache.add("/offline")\` issues a same-origin request that carries cookies, so
// the SSR response (root loader embeds session, user email/username/name and
// unreadNotifications into the HTML) would be stored in CacheStorage. On a
// shared device, after logout, another person going offline would see the
// previous account's identity. CacheStorage is not cleared on logout and the
// SW never re-checks auth, so we cache the anonymous variant instead and key
// it with a fixed "/offline" string rather than the credentialed Request.
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        fetch(OFFLINE_URL, { credentials: "omit" }).then((response) => {
          if (response.ok) return cache.put(OFFLINE_URL, response);
          console.warn("[sw] offline shell prefetch failed:", response.status);
        }),
      )
      .catch((error) => console.warn("[sw] offline shell prefetch failed", error))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME && key !== ASSETS_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigations are network-first and never written to a cache: caching an SSR
  // document would persist per-user content (and shadow deployments).
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(() =>
        caches
          .match(OFFLINE_URL)
          .then((cached) => cached || Response.error()),
      ),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    event.respondWith(
      caches.open(ASSETS_CACHE).then((cache) =>
        cache.match(request).then((cached) => {
          const network = fetch(request)
            .then((response) => {
              if (response.ok) cache.put(request, response.clone());
              return response;
            })
            .catch(() => cached || Response.error());
          return cached || network;
        }),
      ),
    );
  }
});`;
  return new Response(body, {
    headers: {
      "content-type": "application/javascript; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}
