export const purgeExpiredRateLimitsQuery =
  "DELETE FROM rate_limits WHERE expires_at <= ?";

export async function purgeExpiredRateLimits(
  database: D1Database,
  nowMs = Date.now(),
) {
  const result = await database
    .prepare(purgeExpiredRateLimitsQuery)
    .bind(Math.floor(nowMs / 1_000))
    .run();
  return result.meta.changes;
}
