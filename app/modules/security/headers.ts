const TRANSPORT_HEADERS = {
  "strict-transport-security": "max-age=31536000; includeSubDomains",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "strict-origin-when-cross-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=(), payment=()",
} as const;

// React Router streams the hydration context through inline <script> tags, so
// script-src has to allow 'unsafe-inline' until the router exposes a nonce.
// style-src needs it too: Tailwind and component styles are inlined.
export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
  "img-src 'self' data: https:",
  "media-src 'self' https:",
  "font-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self' 'unsafe-inline'",
  "connect-src 'self'",
].join("; ");

function isHtmlDocument(headers: Headers) {
  return headers.get("content-type")?.toLowerCase().startsWith("text/html");
}

/**
 * Adds the transport-level security headers to every response, and the CSP to
 * HTML documents. The response is rebuilt because headers coming from
 * `fetch()` are guarded and cannot be mutated in place.
 */
export function applySecurityHeaders(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [name, value] of Object.entries(TRANSPORT_HEADERS)) {
    headers.set(name, value);
  }
  if (isHtmlDocument(headers)) {
    headers.set("content-security-policy", CONTENT_SECURITY_POLICY);
  }
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}
