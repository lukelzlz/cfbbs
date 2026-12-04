import { afterEach, describe, expect, it, vi } from "vitest";

import {
  consumeRateLimit,
  rateLimitRules,
  rateLimitWindow,
  requestIp,
} from "@/modules/rate-limit.server";

type Call = { sql: string; params: unknown[] };

/**
 * Mirrors the upsert's observable behaviour: rows are keyed by
 * (scope, subject, window_start), the counter stops at `limit`, and an
 * over-limit call returns no row.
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

const fixedNow = new Date("2026-07-01T00:00:00Z");

afterEach(() => {
  vi.useRealTimers();
});

describe("consumeRateLimit", () => {
  it("increments one row per request and reports the remaining budget", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const rule = { name: "test", limit: 3, windowSeconds: 60 };
    const database = fakeDatabase(rule.limit);

    await expect(
      consumeRateLimit(database, { scope: "test", subject: "user-1", rule }),
    ).resolves.toEqual({
      allowed: true,
      remaining: 2,
      retryAfter: 60,
      degraded: false,
    });
    await expect(
      consumeRateLimit(database, { scope: "test", subject: "user-1", rule }),
    ).resolves.toMatchObject({ allowed: true, remaining: 1 });
    await expect(
      consumeRateLimit(database, { scope: "test", subject: "user-1", rule }),
    ).resolves.toMatchObject({ allowed: true, remaining: 0 });

    const { windowStart, expiresAt } = rateLimitWindow(
      rule,
      fixedNow.getTime(),
    );
    expect(database.calls[0].params).toEqual([
      "test",
      "user-1",
      windowStart,
      expiresAt,
      3,
    ]);
    expect(windowStart % rule.windowSeconds).toBe(0);
    expect(expiresAt).toBe(windowStart + rule.windowSeconds);
    expect(database.calls[0].sql).toContain("INSERT INTO rate_limits");
    expect(database.calls[0].sql).toContain("ON CONFLICT");
    expect(database.calls[0].sql).toContain("WHERE count <");
    expect(database.calls[0].sql).toContain("RETURNING count");
  });

  it("rejects once the limit is reached, with zero rows written", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const rule = { name: "test", limit: 2, windowSeconds: 3600 };
    const database = fakeDatabase(rule.limit);

    await consumeRateLimit(database, {
      scope: "test",
      subject: "user-1",
      rule,
    });
    await consumeRateLimit(database, {
      scope: "test",
      subject: "user-1",
      rule,
    });
    await expect(
      consumeRateLimit(database, { scope: "test", subject: "user-1", rule }),
    ).resolves.toEqual({
      allowed: false,
      remaining: 0,
      retryAfter: 3600,
      degraded: false,
    });
  });

  it("normalises the scope and subject before binding them", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const rule = { name: "test", limit: 1, windowSeconds: 60 };
    const database = fakeDatabase(rule.limit);
    await consumeRateLimit(database, {
      scope: " test ",
      subject: "   ",
      rule,
    });

    expect(database.calls[0].params.slice(0, 2)).toEqual(["test", "unknown"]);
  });

  it("fails open when the D1 statement throws", async () => {
    const database = {
      prepare() {
        throw new Error("D1 unavailable");
      },
    } as unknown as D1Database;

    await expect(
      consumeRateLimit(database, {
        scope: "search",
        subject: "user-1",
        rule: rateLimitRules.search,
      }),
    ).resolves.toEqual({
      allowed: true,
      remaining: rateLimitRules.search.limit,
      retryAfter: rateLimitRules.search.windowSeconds,
      degraded: true,
    });
  });

  it("keeps retryAfter inside one window", async () => {
    vi.useFakeTimers();
    const rule = { name: "test", limit: 5, windowSeconds: 600 };
    for (const nowMs of [0, 1_000, 299_999, 600_000, 1_764_831_599_000]) {
      vi.setSystemTime(new Date(nowMs));
      const database = fakeDatabase(rule.limit);
      const result = await consumeRateLimit(database, {
        scope: "test",
        subject: "user-1",
        rule,
      });
      expect(result.retryAfter).toBeGreaterThanOrEqual(1);
      expect(result.retryAfter).toBeLessThanOrEqual(rule.windowSeconds);
    }
  });
});

describe("rateLimitWindow", () => {
  it("aligns fixed windows to epoch boundaries in seconds", () => {
    const rule = { name: "test", limit: 1, windowSeconds: 600 };

    expect(rateLimitWindow(rule, 1_764_831_599_000)).toEqual({
      windowStart: 1_764_831_000,
      expiresAt: 1_764_831_600,
    });
    // One millisecond later is a different window.
    expect(rateLimitWindow(rule, 1_764_831_600_000)).toEqual({
      windowStart: 1_764_831_600,
      expiresAt: 1_764_832_200,
    });
    expect(rateLimitWindow(rule, 1_764_831_600_000).windowStart).not.toBe(
      rateLimitWindow(rule, 1_764_831_599_000).windowStart,
    );
  });
});

describe("requestIp", () => {
  it("prefers the Cloudflare header, then the first forwarded hop", () => {
    expect(
      requestIp(
        new Request("https://example.test", {
          headers: { "cf-connecting-ip": "203.0.113.4" },
        }),
      ),
    ).toBe("203.0.113.4");
    expect(
      requestIp(
        new Request("https://example.test", {
          headers: { "x-forwarded-for": "198.51.100.3, 10.0.0.1" },
        }),
      ),
    ).toBe("198.51.100.3");
    expect(requestIp(new Request("https://example.test"))).toBe("unknown");
  });
});
