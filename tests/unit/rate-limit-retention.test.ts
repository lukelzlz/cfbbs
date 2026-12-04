import { describe, expect, it } from "vitest";

import {
  purgeExpiredRateLimits,
  purgeExpiredRateLimitsQuery,
} from "@/modules/jobs/rate-limit-retention";

describe("rate limit retention", () => {
  it("deletes rows whose window ended, bound to the current epoch second", async () => {
    const statements: Array<{ sql: string; params: unknown[] }> = [];
    const database = {
      prepare(sql: string) {
        return {
          bind(...params: unknown[]) {
            statements.push({ sql, params });
            return { run: async () => ({ meta: { changes: 3 } }) };
          },
        };
      },
    } as unknown as D1Database;

    const nowMs = Date.parse("2026-07-01T00:00:00.900Z");
    await expect(purgeExpiredRateLimits(database, nowMs)).resolves.toBe(3);
    expect(statements[0]).toEqual({
      sql: purgeExpiredRateLimitsQuery,
      params: [Math.floor(nowMs / 1_000)],
    });
    expect(purgeExpiredRateLimitsQuery).toContain("DELETE FROM rate_limits");
    expect(purgeExpiredRateLimitsQuery).toContain("WHERE expires_at <=");
  });
});
