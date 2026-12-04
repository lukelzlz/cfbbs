import { beforeEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({
  getSession: vi.fn(),
}));

// Only the auth provider is stubbed. requireVerifiedSession/getSession and the
// route actions under test run as they do in production.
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

import { action as followAction } from "@/routes/users.$handle.follow";
import { action as reportAction } from "@/routes/posts.$postId.report";
import { action as previewAction } from "@/routes/api.markdown-preview";

function database(emailVerified: boolean) {
  return {
    prepare(sql: string) {
      if (!sql.includes("FROM user")) {
        throw new Error(`unexpected query before authorization: ${sql}`);
      }
      return {
        bind: () => ({
          first: async () => ({
            status: "active",
            emailVerified: emailVerified ? 1 : 0,
          }),
        }),
      };
    },
  };
}

function context(emailVerified: boolean) {
  return {
    cloudflare: {
      env: {
        DB: database(emailVerified),
        APP_ORIGIN: "https://bbs.example",
        BETTER_AUTH_SECRET: "test-secret",
      },
    },
  } as never;
}

function signIn(userId: string | null) {
  provider.getSession.mockResolvedValue(
    userId
      ? {
          user: {
            id: userId,
            email: "user@example.test",
            emailVerified: false,
          },
          session: { id: "session-1", userId },
        }
      : null,
  );
}

function postRequest(path: string) {
  return new Request(`https://bbs.example${path}`, {
    method: "POST",
    body: new FormData(),
  });
}

async function rejection(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("expected the action to reject");
}

beforeEach(() => {
  provider.getSession.mockReset();
});

describe("follow authorization", () => {
  it("redirects anonymous visitors to the login page", async () => {
    signIn(null);
    const error = await rejection(() =>
      followAction({
        params: { handle: "alice" },
        request: postRequest("/users/alice/follow"),
        context: context(true),
      }),
    );
    expect(error).toBeInstanceOf(Response);
    expect((error as Response).status).toBe(302);
    expect((error as Response).headers.get("location")).toBe("/auth/login");
  });

  it("rejects an unverified account with 403", async () => {
    signIn("user-1");
    const error = await rejection(() =>
      followAction({
        params: { handle: "alice" },
        request: postRequest("/users/alice/follow"),
        context: context(false),
      }),
    );
    expect(error).toBeInstanceOf(Response);
    expect((error as Response).status).toBe(403);
    await expect((error as Response).text()).resolves.toContain("验证邮箱");
  });
});

describe("report authorization", () => {
  it("redirects anonymous visitors to the login page", async () => {
    signIn(null);
    const error = await rejection(() =>
      reportAction({
        params: { postId: "post-1" },
        request: postRequest("/posts/post-1/report"),
        context: context(true),
      }),
    );
    expect(error).toBeInstanceOf(Response);
    expect((error as Response).status).toBe(302);
    expect((error as Response).headers.get("location")).toBe("/auth/login");
  });

  it("rejects an unverified account with 403", async () => {
    signIn("user-1");
    const error = await rejection(() =>
      reportAction({
        params: { postId: "post-1" },
        request: postRequest("/posts/post-1/report"),
        context: context(false),
      }),
    );
    expect(error).toBeInstanceOf(Response);
    expect((error as Response).status).toBe(403);
    await expect((error as Response).text()).resolves.toContain("验证邮箱");
  });
});

describe("markdown preview authorization", () => {
  it("returns JSON 401 for anonymous callers", async () => {
    signIn(null);
    const response = (await previewAction({
      params: {},
      request: postRequest("/api/markdown-preview"),
      context: context(true),
    })) as Response;
    expect(response.status).toBe(401);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({
      ok: false,
      message: "请先登录。",
    });
  });

  it("returns JSON 403 for unverified callers", async () => {
    signIn("user-1");
    const response = (await previewAction({
      params: {},
      request: postRequest("/api/markdown-preview"),
      context: context(false),
    })) as Response;
    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toContain("application/json");
    await expect(response.json()).resolves.toEqual({
      ok: false,
      message: "请先验证邮箱后再进行此操作。",
    });
  });
});
