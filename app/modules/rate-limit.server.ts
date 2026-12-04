export type RateLimitRule = {
  name: string;
  limit: number;
  windowSeconds: number;
};

export const rateLimitRules = {
  authIp: { name: "auth-ip", limit: 10, windowSeconds: 600 },
  authAccount: { name: "auth-account", limit: 5, windowSeconds: 600 },
  register: { name: "register", limit: 5, windowSeconds: 3600 },
  write: { name: "write", limit: 30, windowSeconds: 600 },
  upload: { name: "upload", limit: 20, windowSeconds: 600 },
  search: { name: "search", limit: 60, windowSeconds: 60 },
  preview: { name: "preview", limit: 30, windowSeconds: 60 },
  email: { name: "email", limit: 5, windowSeconds: 3600 },
  interaction: { name: "interaction", limit: 60, windowSeconds: 600 },
  report: { name: "report", limit: 10, windowSeconds: 3600 },
} as const satisfies Record<string, RateLimitRule>;

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfter: number;
  degraded: boolean;
};

function keyPart(value: string) {
  return value.trim().slice(0, 160) || "unknown";
}

export function requestIp(request: Request) {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0] ??
    "unknown"
  );
}

/** Fixed window: the start and the first second after it ends, both epoch seconds. */
export function rateLimitWindow(rule: RateLimitRule, nowMs: number) {
  const windowStart =
    Math.floor(nowMs / 1_000 / rule.windowSeconds) * rule.windowSeconds;
  return { windowStart, expiresAt: windowStart + rule.windowSeconds };
}

/**
 * One request writes at most one row; once the limit is reached the DO UPDATE
 * matches nothing, so a rejected request writes zero rows. "No row returned"
 * is the over-limit signal, which is why no second read is needed.
 */
const rateLimitUpsertQuery = `
  INSERT INTO rate_limits (scope, subject, window_start, count, expires_at)
  VALUES (?1, ?2, ?3, 1, ?4)
  ON CONFLICT (scope, subject, window_start) DO UPDATE
    SET count = count + 1
    WHERE count < ?5
  RETURNING count
`;

export async function consumeRateLimit(
  database: D1Database,
  input: { scope: string; subject: string; rule: RateLimitRule },
): Promise<RateLimitResult> {
  const now = Date.now();
  const { windowStart, expiresAt } = rateLimitWindow(input.rule, now);
  const retryAfter = Math.max(1, expiresAt - Math.floor(now / 1_000));
  try {
    const row = await database
      .prepare(rateLimitUpsertQuery)
      .bind(
        keyPart(input.scope),
        keyPart(input.subject),
        windowStart,
        expiresAt,
        input.rule.limit,
      )
      .first<{ count: number }>();
    if (!row)
      return { allowed: false, remaining: 0, retryAfter, degraded: false };
    return {
      allowed: true,
      remaining: Math.max(0, input.rule.limit - row.count),
      retryAfter,
      degraded: false,
    };
  } catch (error) {
    // Rate limiting is an availability aid, not authorization: a storage
    // failure must not turn the sign-in page into a 500. Keep the log useful
    // without writing the user-controlled subject or any request contents.
    console.warn("Rate-limit storage unavailable", {
      scope: input.scope,
      error: error instanceof Error ? error.name : "unknown",
    });
    return {
      allowed: true,
      remaining: input.rule.limit,
      retryAfter: input.rule.windowSeconds,
      degraded: true,
    };
  }
}

/**
 * Writes are counted per signed-in account, and per IP for an anonymous caller:
 * a shared IP still gets its own budget, and signing out cannot reset a
 * spammer's counter.
 */
export async function consumeWriteLimit(
  database: D1Database,
  input: {
    request: Request;
    userId?: string | null;
    scope: string;
    rule: RateLimitRule;
  },
) {
  return consumeRateLimit(database, {
    scope: input.scope,
    subject: input.userId ?? `ip:${requestIp(input.request)}`,
    rule: input.rule,
  });
}

export function rateLimitResponse(retryAfter = 60) {
  return Response.json(
    { ok: false, code: "RATE_LIMITED", message: "请求过于频繁，请稍后再试。" },
    { status: 429, headers: { "retry-after": String(retryAfter) } },
  );
}
