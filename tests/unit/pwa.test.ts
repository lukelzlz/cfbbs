import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { loader as manifestLoader } from "@/routes/manifest[.]webmanifest";
import Offline from "@/routes/offline";
import { loader as serviceWorkerLoader } from "@/routes/sw";

async function serviceWorkerBody() {
  const response = serviceWorkerLoader();
  expect(response.headers.get("content-type")).toBe(
    "application/javascript; charset=utf-8",
  );
  return response.text();
}

// Slice the fetch listener into its navigate branch so assertions cannot be
// satisfied by unrelated code elsewhere in the script (a cache-first navigation
// branch keeps the `request.mode === "navigate"` check but adds caches.match).
function navigateBranch(body: string) {
  const start = body.indexOf('request.mode === "navigate"');
  const end = body.indexOf('startsWith("/assets/")');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return body.slice(start, end);
}

function installBranch(body: string) {
  const start = body.indexOf('addEventListener("install"');
  const end = body.indexOf('addEventListener("activate"');
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return body.slice(start, end);
}

describe("PWA manifest", () => {
  it("serves the required fields and icons", async () => {
    const response = manifestLoader();
    expect(response.headers.get("content-type")).toBe(
      "application/manifest+json",
    );
    const manifest = await response.json();
    expect(manifest).toMatchObject({
      name: "CFBBS",
      short_name: "CFBBS",
      start_url: "/",
      scope: "/",
      display: "standalone",
      background_color: "#ffffff",
      theme_color: "#e56b42",
      lang: "zh-CN",
    });
    expect(manifest.icons).toHaveLength(3);
    expect(manifest.icons).toContainEqual({
      src: "/icons/icon-192.png",
      sizes: "192x192",
      type: "image/png",
      purpose: "any",
    });
    expect(manifest.icons).toContainEqual({
      src: "/icons/icon-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "any",
    });
    expect(manifest.icons).toContainEqual({
      src: "/icons/maskable-512.png",
      sizes: "512x512",
      type: "image/png",
      purpose: "maskable",
    });
  });
});

describe("service worker", () => {
  it("reuses push handling and keeps shared lifecycle hooks", async () => {
    const body = await serviceWorkerBody();
    expect(body).toContain('importScripts("/push-sw.js")');
    expect(body).toContain('request.mode === "navigate"');
    expect(body).toContain('startsWith("/assets/")');
    expect(body).toContain("self.skipWaiting()");
    expect(body).toContain("self.clients.claim()");
  });

  it("serves navigations network-first and never caches them", async () => {
    const branch = navigateBranch(await serviceWorkerBody());
    // Network first: the live response is what navigations get.
    expect(branch).toContain("fetch(request)");
    // ...and the cached response is only the offline shell fallback.
    expect(branch).not.toContain("caches.match(request)");
    expect(branch).not.toContain("cache.put");
    expect(branch).toContain("caches");
    expect(branch).toContain("match(OFFLINE_URL)");
  });

  it("precaches an anonymous offline shell with credentials omitted", async () => {
    const body = await serviceWorkerBody();
    const branch = installBranch(body);
    // cache.add("/offline") would carry cookies and persist the SSR session.
    expect(branch).not.toContain("cache.add(");
    expect(branch).toContain('fetch(OFFLINE_URL, { credentials: "omit" })');
    expect(branch).toContain("cache.put(OFFLINE_URL, response)");
  });

  it("uses versioned cache names that tear down older caches", async () => {
    const body = await serviceWorkerBody();
    expect(body).toContain('const CACHE_NAME = "cfbbs-shell-v2"');
    expect(body).toContain('const ASSETS_CACHE = "cfbbs-assets-v2"');
    expect(body).toContain("caches.delete(key)");
  });
});

describe("offline route", () => {
  it("renders a self-contained offline notice with retry", () => {
    const html = renderToStaticMarkup(createElement(Offline));
    expect(html).toContain("离线了");
    expect(html).toContain("重试");
    // No dependency on the app stylesheet bundle: all styles are inline.
    expect(html).toContain("<style>");
    expect(html).not.toContain("brand__mark");
    expect(html).not.toContain("primary-button");
  });
});
