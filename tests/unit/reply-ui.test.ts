import { describe, expect, it } from "vitest";

import {
  createReplyUiState,
  replySubmissionAccepted,
  replyUiReducer,
} from "@/modules/forum/reply-ui";
import type { ForumPostView } from "@/modules/forum/posts/views.server";

function view(id: string): ForumPostView {
  return {
    id,
    threadId: "thread-1",
    parentPostId: "post-0",
    authorUserId: "user-1",
    authorHandle: "alice",
    authorName: "Alice",
    authorActorUri: null,
    federationObjectId: null,
    renderedHtml: "<p>hello</p>",
    visibility: "public",
    likeCount: 0,
    viewerLiked: false,
    viewerBookmarked: false,
    parentAuthorHandle: null,
    parentAuthorName: null,
    parentRenderedHtml: null,
    parentPublishedAt: null,
    publishedAt: "2026-12-05T11:00:00.000Z",
    updatedAt: "2026-12-05T11:00:00.000Z",
    attachments: [],
    poll: null,
    reactions: [],
    quoteUri: null,
  };
}

describe("reply page state", () => {
  it("appends the new reply on the final page", () => {
    const state = createReplyUiState("submission-1");

    const next = replyUiReducer(state, {
      type: "settled",
      result: { ok: true, post: view("post-1") },
      nextCursor: null,
      loadedPostIds: ["post-0"],
      nextSubmissionId: "submission-2",
    });

    expect(next.appendedPosts.map((post) => post.id)).toEqual(["post-1"]);
    expect(next.notice).toBeNull();
    expect(next.lastReplyId).toBe("post-1");
    expect(next.submissionId).toBe("submission-2");
  });

  it("does not append on an earlier page and points at the last page", () => {
    const state = createReplyUiState();

    const next = replyUiReducer(state, {
      type: "settled",
      result: { ok: true, post: view("post-99") },
      nextCursor: "cursor-page-2",
      loadedPostIds: ["post-0", "post-1"],
      nextSubmissionId: "submission-2",
    });

    expect(next.appendedPosts).toEqual([]);
    expect(next.notice).toBe("已发布，翻到最后一页可见。");
    expect(next.lastReplyId).toBe("post-99");
  });

  it("does not append a reply the loader already rendered", () => {
    const state = createReplyUiState();

    const next = replyUiReducer(state, {
      type: "settled",
      result: { ok: true, post: view("post-1") },
      nextCursor: null,
      loadedPostIds: ["post-0", "post-1"],
      nextSubmissionId: "submission-2",
    });

    expect(next.appendedPosts).toEqual([]);
  });

  it("applies a fetched result only once", () => {
    const state = createReplyUiState();
    const action = {
      type: "settled" as const,
      result: { ok: true as const, post: view("post-1") },
      nextCursor: null,
      loadedPostIds: ["post-0"],
      nextSubmissionId: "submission-2",
    };

    const once = replyUiReducer(state, action);
    const twice = replyUiReducer(once, action);

    expect(twice).toBe(once);
    expect(twice.appendedPosts).toHaveLength(1);
  });
});

describe("reply composer", () => {
  it("empties the editor after a successful reply", () => {
    const state = createReplyUiState();
    expect(replySubmissionAccepted({ ok: true, post: view("post-1") })).toBe(
      true,
    );

    const next = replyUiReducer(state, {
      type: "settled",
      result: { ok: true, post: view("post-1") },
      nextCursor: null,
      loadedPostIds: ["post-0"],
      nextSubmissionId: "submission-2",
    });

    // The composer form is keyed on composerVersion, so a bumped version
    // remounts the editor with an empty textarea and no attachments.
    expect(next.composerVersion).toBe(state.composerVersion + 1);
  });

  it("keeps the editor and its text after the action returns an error", () => {
    const state = createReplyUiState("submission-1");
    const error = { error: "回复失败，请稍后重试。" };

    expect(replySubmissionAccepted(error)).toBe(false);
    const next = replyUiReducer(state, {
      type: "settled",
      result: error,
      nextCursor: null,
      loadedPostIds: ["post-0"],
      nextSubmissionId: "submission-2",
    });

    // The form key is unchanged, so the mounted editor keeps the user's
    // content and is not cleared.
    expect(next).toBe(state);
    expect(next.composerVersion).toBe(state.composerVersion);
    expect(next.submissionId).toBe("submission-1");
  });
});
