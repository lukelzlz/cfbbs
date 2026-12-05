import { describe, expect, it } from "vitest";

import {
  anonymousHtmlCacheKey,
  isEdgeCacheableHtml,
  withEdgeCacheHeaders,
} from "@/modules/security/html-edge-cache";

function keyFor(path: string, init?: RequestInit) {
  return anonymousHtmlCacheKey(new Request(`https://cfbbs.test${path}`, init));
}

describe("anonymousHtmlCacheKey", () => {
  it("caches anonymous document GETs and keys the locale", () => {
    const zh = keyFor("/");
    const en = keyFor("/", {
      headers: { "accept-language": "en-US,en;q=0.9" },
    });

    expect(zh).not.toBeNull();
    expect(new URL(zh!.url).searchParams.get("cfbbs_edge_locale")).toBe(
      "zh-CN",
    );
    expect(new URL(en!.url).searchParams.get("cfbbs_edge_locale")).toBe(
      "en-US",
    );
  });

  it("keeps the query string that changes the rendered page", () => {
    const key = keyFor("/search?q=workers&sort=new");
    expect(new URL(key!.url).searchParams.get("q")).toBe("workers");
    expect(new URL(key!.url).searchParams.get("sort")).toBe("new");
  });

  it("bypasses every request that carries a cookie", () => {
    expect(
      keyFor("/", { headers: { cookie: "cfbbs.session_token=abc" } }),
    ).toBeNull();
    expect(keyFor("/", { headers: { cookie: "cfbbs.theme=dark" } })).toBeNull();
  });

  it("bypasses non-GET, non-document and non-public requests", () => {
    expect(
      anonymousHtmlCacheKey(
        new Request("https://cfbbs.test/", { method: "POST" }),
      ),
    ).toBeNull();
    expect(keyFor("/", { headers: { "sec-fetch-dest": "image" } })).toBeNull();
    expect(keyFor("/settings/security")).toBeNull();
    expect(keyFor("/notifications")).toBeNull();
    expect(keyFor("/admin/users")).toBeNull();
    expect(
      keyFor("/boards/00000000-0000-0000-0000-000000000101.data"),
    ).toBeNull();
  });

  it("allows the public page prefixes", () => {
    for (const path of [
      "/",
      "/boards/00000000-0000-0000-0000-000000000101",
      "/threads/thread-1",
      "/search",
      "/tags/workers",
      "/users/alice",
      "/offline",
    ]) {
      expect(keyFor(path), path).not.toBeNull();
    }
  });
});

describe("isEdgeCacheableHtml", () => {
  const html = () =>
    new Response("<!doctype html>", {
      headers: { "content-type": "text/html; charset=utf-8" },
    });

  it("accepts a 200 HTML response without cookies", () => {
    expect(isEdgeCacheableHtml(html())).toBe(true);
  });

  it("rejects non-200, non-HTML, Set-Cookie and private responses", () => {
    expect(
      isEdgeCacheableHtml(
        new Response("missing", {
          status: 404,
          headers: { "content-type": "text/html" },
        }),
      ),
    ).toBe(false);
    expect(
      isEdgeCacheableHtml(
        new Response("{}", { headers: { "content-type": "application/json" } }),
      ),
    ).toBe(false);
    expect(
      isEdgeCacheableHtml(
        new Response("<!doctype html>", {
          headers: {
            "content-type": "text/html",
            "set-cookie": "cfbbs.session_token=abc",
          },
        }),
      ),
    ).toBe(false);
    expect(
      isEdgeCacheableHtml(
        new Response("<!doctype html>", {
          headers: {
            "content-type": "text/html",
            "cache-control": "private, max-age=0",
          },
        }),
      ),
    ).toBe(false);
  });
});

describe("withEdgeCacheHeaders", () => {
  it("sets a short edge TTL, keeps no-transform and never caches in browsers", () => {
    const response = withEdgeCacheHeaders(
      new Response("<!doctype html>", {
        headers: {
          "content-type": "text/html",
          "cache-control": "no-transform",
        },
      }),
      "miss",
    );

    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=0, s-maxage=30, no-transform",
    );
    expect(response.headers.get("vary")).toBe("Accept-Language");
    expect(response.headers.get("x-cfbbs-edge-cache")).toBe("miss");
  });
});
