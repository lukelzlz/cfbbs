import { localeFromAcceptLanguage } from "@/modules/i18n/messages";

const CACHE_TTL_SECONDS = 30;
const CACHE_KEY_PARAM = "cfbbs_edge_locale";

// tsconfig.cloudflare includes the DOM lib, whose `CacheStorage` declaration
// has no `default` property and shadows the Workers one. The runtime object is
// the Workers default cache, so narrow it structurally at the single call site.
type EdgeCache = {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
};

export function edgeHtmlCache(): EdgeCache {
  return (caches as unknown as { default: EdgeCache }).default;
}

// Only pages whose anonymous HTML depends solely on the URL and UI locale.
// Auth, settings, notifications, bookmarks, admin and ActivityPub routes are
// deliberately absent: they either need a session or must never be shared.
const PUBLIC_HTML_PATH =
  /^\/(?:$|boards(?:\/|$)|threads(?:\/|$)|search$|tags(?:\/|$)|users(?:\/|$)|offline$)/;

/**
 * Builds the Cache API key for an anonymous document request, or returns null
 * when the request must bypass the edge cache.
 *
 * The gate is the absence of every cookie, not just the session cookie:
 * `cfbbs.locale` and `cfbbs.theme` change the rendered document, so requests
 * carrying them are served fresh. That also keeps logged-in responses out
 * without relying on `Vary: Cookie`.
 */
export function anonymousHtmlCacheKey(request: Request): Request | null {
  if (request.method !== "GET") return null;
  if (request.headers.has("cookie") || request.headers.has("authorization")) {
    return null;
  }
  const destination = request.headers.get("sec-fetch-dest");
  if (destination && destination !== "document") return null;

  const url = new URL(request.url);
  if (url.pathname.endsWith(".data")) return null;
  if (!PUBLIC_HTML_PATH.test(url.pathname)) return null;

  const locale = localeFromAcceptLanguage(
    request.headers.get("accept-language"),
  );
  // The HTML differs by locale (nav labels, sorting labels, …), so the locale
  // is part of the key instead of a header the Cache API may not honour.
  url.searchParams.set(CACHE_KEY_PARAM, locale);
  return new Request(url.toString(), { method: "GET" });
}

export function isEdgeCacheableHtml(response: Response): boolean {
  if (response.status !== 200) return false;
  const contentType = response.headers
    .get("content-type")
    ?.toLowerCase()
    .trim();
  if (!contentType?.startsWith("text/html")) return false;
  if (response.headers.has("set-cookie")) return false;

  const cacheControl = response.headers.get("cache-control")?.toLowerCase();
  if (cacheControl && /\b(?:private|no-store)\b/.test(cacheControl)) {
    return false;
  }
  return true;
}

/**
 * Rewrites the cache headers of an HTML response. Stored copies are private to
 * the edge (`max-age=0` keeps browsers from reusing them) and expire after a
 * short TTL; `no-transform` preserves the anti-CF-injection behaviour.
 */
export function withEdgeCacheHeaders(
  response: Response,
  state: "hit" | "miss" | null,
): Response {
  const headers = new Headers(response.headers);
  headers.set(
    "cache-control",
    `public, max-age=0, s-maxage=${CACHE_TTL_SECONDS}, no-transform`,
  );
  headers.set("vary", "Accept-Language");
  if (state) headers.set("x-cfbbs-edge-cache", state);

  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
