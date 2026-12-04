import { describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  getSession: vi.fn(),
  requireVerifiedSession: vi.fn(),
}));

vi.mock("@/modules/identity/auth.server", () => auth);

import { action as followAction } from "@/routes/users.$handle.follow";
import { action as reportAction } from "@/routes/posts.$postId.report";
import { action as previewAction } from "@/routes/api.markdown-preview";

function forbiddenDatabase() {
  return new Proxy(
    {},
    {
      get() {
        throw new Error("database must not be touched before authorization");
      },
    },
  );
}

function context() {
  return { cloudflare: { env: { DB: forbiddenDatabase() } } } as never;
}

function postRequest(path: string) {
  return new Request(`https://bbs.example${path}`, {
    method: "POST",
    body: new FormData(),
  });
}

describe("write routes require a verified session", () => {
  it("rejects unverified follows with the auth error and no database work", async () => {
    auth.requireVerifiedSession.mockRejectedValueOnce(
      new Response("请先验证邮箱后再进行此操作。", { status: 403 }),
    );

    await expect(
      followAction({
        params: { handle: "alice" },
        request: postRequest("/users/alice/follow"),
        context: context(),
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("rejects unverified reports with the auth error and no database work", async () => {
    auth.requireVerifiedSession.mockRejectedValueOnce(
      new Response("请先验证邮箱后再进行此操作。", { status: 403 }),
    );

    await expect(
      reportAction({
        params: { postId: "post-1" },
        request: postRequest("/posts/post-1/report"),
        context: context(),
      }),
    ).rejects.toMatchObject({ status: 403 });
  });

  it("rejects anonymous markdown previews before rate limiting or rendering", async () => {
    auth.requireVerifiedSession.mockRejectedValueOnce(
      new Response("请先登录。", { status: 401 }),
    );

    await expect(
      previewAction({
        params: {},
        request: postRequest("/api/markdown-preview"),
        context: context(),
      }),
    ).rejects.toMatchObject({ status: 401 });
  });
});
