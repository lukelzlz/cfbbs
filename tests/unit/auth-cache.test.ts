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

  it("does not share instances between distinct env objects", () => {
    // Tests and multi-tenant runtimes construct env literals; a cache hit must
    // never leak configuration from one env object into another.
    expect(createAuth(environment())).not.toBe(createAuth(environment()));
  });

  it("rebuilds the instance when the origin changes on the same env object", () => {
    const env = environment();
    const first = createAuth(env);

    env.APP_ORIGIN = "https://other.example.test";
    const second = createAuth(env);

    expect(second).not.toBe(first);
    expect(second.options.baseURL).toBe("https://other.example.test");
  });

  it("rebuilds the instance when email delivery mode changes", () => {
    const env = environment();
    const first = createAuth(env);

    env.EMAIL_MODE = "http";
    const second = createAuth(env);

    expect(second).not.toBe(first);
    expect(second.options.emailVerification?.sendOnSignUp).toBe(true);
  });

  it("keeps serving the cached instance while its config is unchanged", () => {
    const env = environment({ EMAIL_MODE: "http" });
    const first = createAuth(env);

    env.EMAIL_MODE = " http ";
    expect(createAuth(env).options.emailVerification?.sendOnSignUp).toBe(true);
    expect(createAuth(env)).toBe(first);
  });
});
