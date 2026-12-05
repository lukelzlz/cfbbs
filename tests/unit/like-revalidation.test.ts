import { describe, expect, it } from "vitest";

import {
  isLikeActionPath,
  shouldRevalidateAfterLike,
} from "@/modules/forum/like-revalidation";

describe("like revalidation", () => {
  it("recognises the like action path with or without the data suffix", () => {
    expect(isLikeActionPath("/posts/abc/like")).toBe(true);
    expect(isLikeActionPath("/posts/abc/like.data")).toBe(true);
    expect(isLikeActionPath("https://cfbbs.test/posts/abc/like")).toBe(true);
    expect(isLikeActionPath("/posts/abc/like?x=1")).toBe(true);
  });

  it("leaves every other submission revalidating as before", () => {
    expect(isLikeActionPath("/posts/abc/bookmark")).toBe(false);
    expect(isLikeActionPath("/posts/abc/like/extra")).toBe(false);
    expect(isLikeActionPath(null)).toBe(false);
    expect(
      shouldRevalidateAfterLike({
        formAction: "/posts/abc/bookmark",
        defaultShouldRevalidate: true,
      }),
    ).toBe(true);
  });

  it("skips loader revalidation only for a like submission", () => {
    expect(
      shouldRevalidateAfterLike({
        formAction: "/posts/abc/like",
        defaultShouldRevalidate: true,
      }),
    ).toBe(false);
    expect(
      shouldRevalidateAfterLike({
        formAction: null,
        defaultShouldRevalidate: true,
      }),
    ).toBe(true);
  });
});
