import { describe, expect, it } from "vitest";

import {
  applySecurityHeaders,
  CONTENT_SECURITY_POLICY,
} from "@/modules/security/headers";

function htmlResponse(body = "<html><body>ok</body></html>") {
  return new Response(body, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-transform",
    },
    status: 201,
    statusText: "Created",
  });
}

describe("applySecurityHeaders", () => {
  it("adds every transport header to HTML responses", () => {
    const headers = applySecurityHeaders(htmlResponse()).headers;

    expect(headers.get("strict-transport-security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(headers.get("x-content-type-options")).toBe("nosniff");
    expect(headers.get("x-frame-options")).toBe("DENY");
    expect(headers.get("referrer-policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(headers.get("permissions-policy")).toBe(
      "camera=(), microphone=(), geolocation=(), payment=()",
    );
  });

  it("sets the CSP on HTML documents only", () => {
    expect(
      applySecurityHeaders(htmlResponse()).headers.get(
        "content-security-policy",
      ),
    ).toBe(CONTENT_SECURITY_POLICY);

    const json = applySecurityHeaders(
      new Response("{}", { headers: { "content-type": "application/json" } }),
    );
    expect(json.headers.get("content-security-policy")).toBeNull();
    expect(json.headers.get("x-frame-options")).toBe("DENY");
  });

  it("keeps the status, body and existing headers intact", async () => {
    const response = applySecurityHeaders(htmlResponse("<p>hello</p>"));

    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(response.headers.get("cache-control")).toBe("no-transform");
    await expect(response.text()).resolves.toBe("<p>hello</p>");
  });
});
