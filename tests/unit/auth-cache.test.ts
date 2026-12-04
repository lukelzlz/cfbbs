import { describe, expect, it } from "vitest";

import {
  createAuth,
  type AuthEnvironment,
} from "@/modules/identity/auth.server";

const database = {} as D1Database;

function environment(
  overrides: Partial<AuthEnvironment> = {},
): AuthEnvironment {
  return {
    DB: database,
    APP_ORIGIN: "https://bbs.example.test",
    BETTER_AUTH_SECRET: "a-test-secret-long-enough-for-better-auth",
    ...overrides,
  };
}

describe("createAuth cache", () => {
  it("returns the same instance for repeated calls with the same env", () => {
    const env = environment();

    expect(createAuth(env)).toBe(createAuth(env));
  });

  it("shares the instance across distinct env objects with the same config", () => {
    // workerd constructs a fresh env object per request; identity must not
    // matter, only the configuration baked into the instance.
    const first = environment();
    const second = environment();

    expect(second).not.toBe(first);
    expect(createAuth(second)).toBe(createAuth(first));
  });

  it("rebuilds the instance when the secret changes", () => {
    const first = createAuth(environment());

    const second = createAuth(
      environment({
        BETTER_AUTH_SECRET: "another-secret-that-is-long-enough-32",
      }),
    );

    expect(second).not.toBe(first);
  });

  it("rebuilds the instance when the origin changes", () => {
    const first = createAuth(environment());

    const second = createAuth(
      environment({ APP_ORIGIN: "https://other.example.test" }),
    );

    expect(second).not.toBe(first);
    expect(second.options.baseURL).toBe("https://other.example.test");
  });

  it("rebuilds the instance when email delivery mode changes", () => {
    const first = createAuth(environment());
    const second = createAuth(environment({ EMAIL_MODE: "http" }));

    expect(second).not.toBe(first);
    expect(second.options.emailVerification?.sendOnSignUp).toBe(true);
  });

  it("keeps the cached instance while the effective config is unchanged", () => {
    const first = createAuth(environment({ EMAIL_MODE: "http" }));

    expect(createAuth(environment({ EMAIL_MODE: " http " }))).toBe(first);
  });
});
