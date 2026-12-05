import type { ForumPostView } from "./posts/views.server";

/**
 * The data the reply action hands back to the fetcher. Kept here so the
 * component and its tests agree on one shape.
 */
export type ReplyActionResult =
  | { ok: true; post: ForumPostView }
  | { error: string };

export type ReplyUiState = {
  appendedPosts: ForumPostView[];
  notice: string | null;
  lastReplyId: string | null;
  /** The id the next submission uses, so retries are not deduplicated. */
  submissionId: string;
  /**
   * Bumped whenever a reply is accepted. The composer form is keyed on this
   * value, so a successful post remounts the editor (empty inputs) while a
   * failed action leaves the mounted form, and its text, untouched.
   */
  composerVersion: number;
};

export function createReplyUiState(
  submissionId: string = crypto.randomUUID(),
): ReplyUiState {
  return {
    appendedPosts: [],
    notice: null,
    lastReplyId: null,
    submissionId,
    composerVersion: 0,
  };
}

export type ReplyUiAction = {
  type: "settled";
  result: ReplyActionResult;
  /** `nextCursor` of the page that was open when the reply was submitted. */
  nextCursor: string | null;
  /** Ids already rendered by the loader for that page. */
  loadedPostIds: readonly string[];
  nextSubmissionId: string;
};

/**
 * Replies sort last by published_at, so only the final page can show one
 * inline. Any earlier page reports the successful post instead of inserting it
 * out of order. Failed results leave the state untouched so the composer and
 * its draft survive.
 */
export function replyUiReducer(
  state: ReplyUiState,
  action: ReplyUiAction,
): ReplyUiState {
  if (!replySubmissionAccepted(action.result)) return state;
  const post = action.result.post;
  if (state.lastReplyId === post.id) return state;
  const appendToPage =
    action.nextCursor === null &&
    !action.loadedPostIds.includes(post.id);
  return {
    appendedPosts: appendToPage
      ? [...state.appendedPosts, post]
      : state.appendedPosts,
    notice: appendToPage ? null : "已发布，翻到最后一页可见。",
    lastReplyId: post.id,
    submissionId: action.nextSubmissionId,
    composerVersion: state.composerVersion + 1,
  };
}

/**
 * A fetcher result only resets the composer when it carries a created post.
 * Field errors, rate-limit bounces and other failures leave the form mounted
 * with the user's draft intact.
 */
export function replySubmissionAccepted(
  result: ReplyActionResult | undefined,
): result is { ok: true; post: ForumPostView } {
  return Boolean(result && "post" in result);
}
