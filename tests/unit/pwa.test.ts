import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { loader as manifestLoader } from "@/routes/manifest[.]webmanifest";
import Offline from "@/routes/offline";
import { loader as serviceWorkerLoader } from "@/routes/sw";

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
  it("reuses push handling and routes navigations through the offline fallback", async () => {
    const response = serviceWorkerLoader();
    expect(response.headers.get("content-type")).toBe(
      "application/javascript; charset=utf-8",
    );
    const body = await response.text();
    expect(body).toContain('importScripts("/push-sw.js")');
    expect(body).toContain('request.mode === "navigate"');
    expect(body).toContain('startsWith("/assets/")');
    expect(body).toContain("self.skipWaiting()");
    expect(body).toContain("self.clients.claim()");
  });
});

describe("offline route", () => {
  it("renders a static offline notice with retry", () => {
    const html = renderToStaticMarkup(createElement(Offline));
    expect(html).toContain("离线了");
    expect(html).toContain("重试");
  });
});
