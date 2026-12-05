import { describe, expect, it } from "vitest";

import {
  isReplyActionPath,
  shouldRevalidateAfterForumAction,
} from "@/modules/forum/action-revalidation";

describe("reply action path", () => {
  it("recognises the thread route with or without the data suffix", () => {
    expect(isReplyActionPath("/threads/thread-1")).toBe(true);
    expect(isReplyActionPath("/threads/thread-1.data")).toBe(true);
    expect(isReplyActionPath("https://cfbbs.test/threads/thread-1")).toBe(true);
    expect(isReplyActionPath("/threads/thread-1?cursor=abc")).toBe(true);
  });

  it("does not match child actions or unrelated paths", () => {
    expect(isReplyActionPath("/threads/thread-1/subscription")).toBe(false);
    expect(isReplyActionPath("/threads/thread-1/moderation")).toBe(false);
    expect(isReplyActionPath("/threads")).toBe(false);
    expect(isReplyActionPath("/boards/board-1")).toBe(false);
    expect(isReplyActionPath(null)).toBe(false);
  });
});

describe("shouldRevalidateAfterForumAction", () => {
  it("skips loader revalidation for a reply submission", () => {
    expect(
      shouldRevalidateAfterForumAction({
        formAction: "/threads/thread-1",
        defaultShouldRevalidate: true,
      }),
    ).toBe(false);
    expect(
      shouldRevalidateAfterForumAction({
        formAction: "/threads/thread-1.data",
        defaultShouldRevalidate: true,
      }),
    ).toBe(false);
  });

  it("still skips revalidation for a like submission", () => {
    expect(
      shouldRevalidateAfterForumAction({
        formAction: "/posts/post-1/like",
        defaultShouldRevalidate: true,
      }),
    ).toBe(false);
  });

  it("keeps every other action revalidating as before", () => {
    for (const formAction of [
      "/threads/thread-1/subscription",
      "/threads/thread-1/moderation",
      "/posts/post-1/bookmark",
      "/posts/post-1/react",
      "/threads/thread-1/edit",
      null,
    ]) {
      expect(
        shouldRevalidateAfterForumAction({
          formAction,
          defaultShouldRevalidate: true,
        }),
      ).toBe(true);
    }
  });
});
