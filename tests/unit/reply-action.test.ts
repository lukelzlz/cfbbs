import { afterEach, describe, expect, it, vi } from "vitest";

const provider = vi.hoisted(() => ({ getSession: vi.fn() }));
const forum = vi.hoisted(() => ({
  loadForumThread: vi.fn(),
  loadForumBoard: vi.fn(),
  canViewForumBoard: vi.fn(),
  canViewPrivateForumContent: vi.fn(),
  canReplyInForumBoard: vi.fn(),
  isForumBoardWithinPrivateTree: vi.fn(),
  authorizeDatabase: vi.fn(),
  loadThreadSubscription: vi.fn(),
  createReply: vi.fn(),
  loadForumThreadPostView: vi.fn(),
  assembleForumPostViews: vi.fn(),
  consumeRateLimit: vi.fn(),
}));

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

vi.mock("@/modules/forum/read.server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/modules/forum/read.server")>();
  return {
    ...actual,
    loadForumThread: forum.loadForumThread,
    loadForumBoard: forum.loadForumBoard,
  };
});

vi.mock("@/modules/forum/access.server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/modules/forum/access.server")>();
  return {
    ...actual,
    canViewForumBoard: forum.canViewForumBoard,
    canViewPrivateForumContent: forum.canViewPrivateForumContent,
    canReplyInForumBoard: forum.canReplyInForumBoard,
    isForumBoardWithinPrivateTree: forum.isForumBoardWithinPrivateTree,
  };
});

vi.mock("@/modules/permissions/authorization.server", () => ({
  authorizeDatabase: forum.authorizeDatabase,
}));

vi.mock("@/modules/forum/subscriptions", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/modules/forum/subscriptions")>();
  return { ...actual, loadThreadSubscription: forum.loadThreadSubscription };
});

vi.mock("@/modules/forum/posts/service", () => ({
  createReply: forum.createReply,
}));

vi.mock("@/modules/forum/posts/views.server", () => ({
  assembleForumPostViews: forum.assembleForumPostViews,
  loadForumThreadPostView: forum.loadForumThreadPostView,
}));

vi.mock("@/modules/rate-limit.server", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@/modules/rate-limit.server")>();
  return { ...actual, consumeRateLimit: forum.consumeRateLimit };
});

import {
  action as replyAction,
  shouldRevalidate as replyShouldRevalidate,
} from "@/routes/threads.$threadId";

const thread = {
  id: "thread-1",
  boardId: "board-1",
  firstPostId: "post-0",
  title: "Thread",
  isPinned: false,
  isLocked: false,
  firstPostVisibility: "public" as const,
  createdAt: "2026-12-05T10:00:00.000Z",
};

const board = {
  id: "board-1",
  parentId: null,
  slug: "general",
  title: "General",
  description: "",
  mode: "posting" as const,
  visibility: "public" as const,
};

const postView = {
  id: "post-1",
  threadId: "thread-1",
  parentPostId: "post-0",
  authorUserId: "user-1",
  authorHandle: "alice",
  authorName: "Alice",
  authorActorUri: null,
  federationObjectId: "https://bbs.test/notes/post-1",
  renderedHtml: "<p>hello</p>",
  visibility: "public" as const,
  likeCount: 0,
  viewerLiked: false,
  viewerBookmarked: false,
  parentAuthorHandle: "bob",
  parentAuthorName: "Bob",
  parentRenderedHtml: "<p>parent</p>",
  parentPublishedAt: "2026-12-05T10:00:00.000Z",
  publishedAt: "2026-12-05T11:00:00.000Z",
  updatedAt: "2026-12-05T11:00:00.000Z",
  attachments: [],
  poll: null,
  reactions: [],
  quoteUri: null,
};

function fakeDatabase() {
  return {
    prepare(sql: string) {
      return {
        bind() {
          return {
            first: async () => {
              if (sql.includes("FROM user WHERE id = ?")) {
                return { status: "active", emailVerified: 1 };
              }
              if (sql.includes("SELECT id, thread_id AS threadId, state")) {
                return {
                  id: "post-0",
                  threadId: "thread-1",
                  state: "published",
                  visibility: "public",
                };
              }
              throw new Error(`unexpected query: ${sql}`);
            },
          };
        },
      };
    },
  } as unknown as D1Database;
}

function replyRequest(markdown = "hello") {
  const body = new FormData();
  body.set("markdown", markdown);
  body.set("postId", "post-1");
  body.set("replyTo", "post-0");
  return new Request("https://bbs.test/threads/thread-1", {
    method: "POST",
    headers: { referer: "https://bbs.test/threads/thread-1" },
    body,
  });
}

function context(database: D1Database = fakeDatabase()) {
  return {
    cloudflare: {
      env: {
        DB: database,
        APP_ORIGIN: "https://bbs.test",
        BETTER_AUTH_SECRET: "test-secret",
      },
    },
  } as never;
}

function signedIn() {
  provider.getSession.mockResolvedValue({
    user: {
      id: "user-1",
      email: "alice@example.test",
      emailVerified: true,
      username: "alice",
    },
    session: { id: "session-1", userId: "user-1" },
  });
  forum.loadForumThread.mockResolvedValue(thread);
  forum.loadForumBoard.mockResolvedValue(board);
  forum.canViewForumBoard.mockResolvedValue(true);
  forum.canViewPrivateForumContent.mockResolvedValue(true);
  forum.canReplyInForumBoard.mockResolvedValue(true);
  forum.isForumBoardWithinPrivateTree.mockResolvedValue(false);
  forum.authorizeDatabase.mockResolvedValue({ allowed: false });
  forum.loadThreadSubscription.mockResolvedValue(null);
  forum.consumeRateLimit.mockResolvedValue({
    allowed: true,
    remaining: 10,
    retryAfter: 60,
    degraded: false,
  });
  forum.createReply.mockResolvedValue({
    postId: "post-1",
    duplicate: false,
  });
  forum.loadForumThreadPostView.mockResolvedValue(postView);
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("reply action", () => {
  it("returns the rendered post instead of redirecting to the thread", async () => {
    signedIn();

    // `data()` returns a serializable payload, not a Response: the framework
    // wraps it in the .data response.
    const result = await replyAction({
      params: { threadId: "thread-1" },
      request: replyRequest(),
      context: context(),
    });

    expect(result).toEqual({
      type: "DataWithResponseInit",
      data: { ok: true, post: postView },
      init: null,
    });
    expect(forum.createReply).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        postId: "post-1",
        threadId: "thread-1",
        parentPostId: "post-0",
        markdown: "hello",
        visibility: "public",
      }),
    );
    expect(forum.loadForumThreadPostView).toHaveBeenCalledWith(
      expect.anything(),
      "https://bbs.test",
      expect.objectContaining({
        threadId: "thread-1",
        postId: "post-1",
        includePrivate: true,
        viewerUserId: "user-1",
      }),
    );
  });

  it("keeps returning a field error for invalid input", async () => {
    signedIn();

    const result = await replyAction({
      params: { threadId: "thread-1" },
      request: replyRequest("   "),
      context: context(),
    });

    expect(result).toMatchObject({
      data: { error: expect.any(String) },
      init: { status: 400 },
    });
    expect(forum.createReply).not.toHaveBeenCalled();
  });

  it("still bounces an over-limit reply back with ?error=", async () => {
    signedIn();
    forum.consumeRateLimit.mockResolvedValue({
      allowed: false,
      remaining: 0,
      retryAfter: 90,
      degraded: false,
    });

    const response = (await replyAction({
      params: { threadId: "thread-1" },
      request: replyRequest(),
      context: context(),
    })) as Response;

    expect(response.status).toBe(302);
    const location = new URL(
      response.headers.get("location") ?? "",
      "https://bbs.test",
    );
    expect(location.pathname).toBe("/threads/thread-1");
    expect(location.searchParams.get("error")).toBeTruthy();
    expect(response.headers.get("retry-after")).toBe("90");
    expect(forum.createReply).not.toHaveBeenCalled();
  });

  it("keeps rejecting replies when the board forbids them", async () => {
    signedIn();
    forum.canReplyInForumBoard.mockResolvedValue(false);

    await expect(
      replyAction({
        params: { threadId: "thread-1" },
        request: replyRequest(),
        context: context(),
      }),
    ).rejects.toMatchObject({ status: 403 });
    expect(forum.createReply).not.toHaveBeenCalled();
  });
});

describe("thread route revalidation", () => {
  const args = (formAction: string | null) => ({
    formAction,
    defaultShouldRevalidate: true,
  });

  it("skips the loader for the reply submission itself", () => {
    expect(replyShouldRevalidate(args("/threads/thread-1") as never)).toBe(
      false,
    );
    expect(replyShouldRevalidate(args("/threads/thread-1.data") as never)).toBe(
      false,
    );
  });

  it("keeps revalidating for the other thread actions", () => {
    expect(
      replyShouldRevalidate(args("/threads/thread-1/subscription") as never),
    ).toBe(true);
    expect(
      replyShouldRevalidate(args("/threads/thread-1/moderation") as never),
    ).toBe(true);
    expect(replyShouldRevalidate(args("/posts/post-1/like") as never)).toBe(
      false,
    );
  });
});
