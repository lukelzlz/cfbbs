import { afterEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({
  getSession: vi.fn(),
}));

// Only the auth provider is stubbed; requireVerifiedSession and the route
// actions run as they do in production.
vi.mock("better-auth", async (importOriginal) => {
  const actual = await importOriginal<typeof import("better-auth")>();
  return {
    ...actual,
    betterAuth: () => ({
      api: { getSession: provider.getSession },
      handler: async () => new Response(null, { status: 404 }),
    }),
  };
});

import {
  consumeWriteLimit,
  rateLimitResponse,
  rateLimitRules,
} from "@/modules/rate-limit.server";
import { action as reportAction } from "@/routes/posts.$postId.report";

type Call = { sql: string; params: unknown[] };

/**
 * Same observable behaviour as the D1 upsert: rows are keyed by
 * (scope, subject, window_start) and an over-limit call returns no row.
 */
function fakeDatabase(limit: number, calls: Call[] = []) {
  const counters = new Map<string, number>();
  return {
    calls,
    prepare(sql: string) {
      return {
        bind(...params: unknown[]) {
          calls.push({ sql, params });
          const key = params.slice(0, 3).join("|");
          return {
            first: async () => {
              const current = counters.get(key) ?? 0;
              if (current >= limit) return null;
              const next = current + 1;
              counters.set(key, next);
              return { count: next };
            },
            run: async () => ({ meta: { changes: 0 } }),
          };
        },
      };
    },
  } as unknown as D1Database & { calls: Call[] };
}

function writeRequest(headers: Record<string, string> = {}) {
  return new Request("https://bbs.example/posts/post-1/like", {
    method: "POST",
    headers,
    body: new FormData(),
  });
}

const fixedNow = new Date("2026-07-01T00:00:00Z");

afterEach(() => {
  vi.useRealTimers();
  provider.getSession.mockReset();
});

describe("consumeWriteLimit", () => {
  it("lets a signed-in user write up to the interaction limit", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const { limit } = rateLimitRules.interaction;
    const database = fakeDatabase(limit);
    const input = {
      request: writeRequest(),
      userId: "user-1",
      scope: "interaction",
      rule: rateLimitRules.interaction,
    };

    for (let attempt = 1; attempt <= limit; attempt += 1) {
      const result = await consumeWriteLimit(database, input);
      expect(result.allowed).toBe(true);
      expect(result.remaining).toBe(limit - attempt);
    }

    const rejected = await consumeWriteLimit(database, input);
    expect(rejected).toEqual({
      allowed: false,
      remaining: 0,
      retryAfter: rateLimitRules.interaction.windowSeconds,
      degraded: false,
    });
    // The account is the counter key, not the request address.
    expect(database.calls[0].params.slice(0, 2)).toEqual([
      "interaction",
      "user-1",
    ]);
  });

  it("counts anonymous writes per client IP", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const rule = { name: "test", limit: 2, windowSeconds: 600 };
    const database = fakeDatabase(rule.limit);

    const first = await consumeWriteLimit(database, {
      request: writeRequest({ "cf-connecting-ip": "203.0.113.9" }),
      scope: "interaction",
      rule,
    });
    const second = await consumeWriteLimit(database, {
      request: writeRequest({ "cf-connecting-ip": "203.0.113.9" }),
      scope: "interaction",
      rule,
    });
    const third = await consumeWriteLimit(database, {
      request: writeRequest({ "cf-connecting-ip": "203.0.113.9" }),
      scope: "interaction",
      rule,
    });

    expect([first.allowed, second.allowed, third.allowed]).toEqual([
      true,
      true,
      false,
    ]);
    expect(database.calls[0].params[1]).toBe("ip:203.0.113.9");
    expect(
      database.calls.every((call) => call.params[1] === "ip:203.0.113.9"),
    ).toBe(true);

    // A different address keeps its own budget.
    const other = await consumeWriteLimit(database, {
      request: writeRequest({ "cf-connecting-ip": "198.51.100.7" }),
      scope: "interaction",
      rule,
    });
    expect(other).toMatchObject({ allowed: true, remaining: 1 });
  });

  it("treats a missing IP header as one shared anonymous subject", async () => {
    const rule = { name: "test", limit: 5, windowSeconds: 60 };
    const database = fakeDatabase(rule.limit);

    await consumeWriteLimit(database, {
      request: writeRequest(),
      scope: "interaction",
      rule,
    });

    expect(database.calls[0].params[1]).toBe("ip:unknown");
  });
});

describe("rateLimitResponse", () => {
  it("answers 429 with a readable message and retry-after", async () => {
    const response = rateLimitResponse(120);

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("120");
    await expect(response.json()).resolves.toEqual({
      ok: false,
      code: "RATE_LIMITED",
      message: "请求过于频繁，请稍后再试。",
    });
  });
});

describe("write rules", () => {
  it("keeps writes tighter than the browsing allowance", () => {
    const interactionPerMinute =
      rateLimitRules.interaction.limit /
      (rateLimitRules.interaction.windowSeconds / 60);
    const searchPerMinute =
      rateLimitRules.search.limit / (rateLimitRules.search.windowSeconds / 60);

    expect(interactionPerMinute).toBeLessThan(searchPerMinute);
    expect(rateLimitRules.report.limit).toBeLessThan(
      rateLimitRules.interaction.limit,
    );
  });
});

describe("report action", () => {
  function context(limitExceeded: boolean) {
    const calls: Call[] = [];
    return {
      calls,
      cloudflare: {
        env: {
          DB: {
            prepare(sql: string) {
              return {
                bind(...params: unknown[]) {
                  calls.push({ sql, params });
                  return {
                    first: async () => {
                      if (sql.includes("FROM user"))
                        return { status: "active", emailVerified: 1 };
                      if (sql.includes("INSERT INTO rate_limits"))
                        return limitExceeded ? null : { count: 1 };
                      throw new Error(`unexpected query: ${sql}`);
                    },
                    run: async () => ({ meta: { changes: 0 } }),
                  };
                },
              };
            },
          },
          APP_ORIGIN: "https://bbs.example",
          BETTER_AUTH_SECRET: "test-secret",
        },
      },
    } as never;
  }

  it("returns 429 before touching the post when the caller is over the limit", async () => {
    provider.getSession.mockResolvedValue({
      user: { id: "user-1", email: "user@example.test", emailVerified: true },
      session: { id: "session-1", userId: "user-1" },
    });
    const env = context(true);

    const response = await reportAction({
      params: { postId: "post-1" },
      request: writeRequest(),
      context: env,
    });

    expect(response.status).toBe(429);
    const retryAfter = Number(response.headers.get("retry-after"));
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(rateLimitRules.report.windowSeconds);
    await expect(response.json()).resolves.toMatchObject({
      code: "RATE_LIMITED",
      message: "请求过于频繁，请稍后再试。",
    });
    expect((env as unknown as { calls: Call[] }).calls).toHaveLength(2);
  });
});
