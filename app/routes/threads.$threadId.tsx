import {
  Form,
  Link,
  data,
  redirect,
  useFetcher,
  useSearchParams,
} from "react-router";
import { useEffect, useReducer, useState } from "react";

import type { Route } from "./+types/threads.$threadId";
import { LikeButton } from "@/components/like-button";
import { shouldRevalidateAfterForumAction } from "@/modules/forum/action-revalidation";
import { MarkdownEditor } from "@/components/markdown-editor";
import {
  canReplyInForumBoard,
  canViewForumBoard,
  canViewPrivateForumContent,
  isForumBoardWithinPrivateTree,
} from "@/modules/forum/access.server";
import { validateReplyInput } from "@/modules/forum/input";
import {
  decodeForumPostCursor,
  listForumThreadPosts,
  loadForumBoard,
  loadForumThread,
} from "@/modules/forum/read.server";
import { createReply } from "@/modules/forum/posts/service";
import { validateAttachmentIds } from "@/modules/media";
import {
  assembleForumPostViews,
  loadForumThreadPostView,
  type ForumPostView,
} from "@/modules/forum/posts/views.server";
import {
  getSession,
  requireVerifiedSession,
} from "@/modules/identity/auth.server";
import { loadThreadSubscription } from "@/modules/forum/subscriptions";
import { MediaGallery } from "@/components/media-gallery";
import {
  clearLocalDraft,
  draftStorageKey,
} from "@/components/draft-storage";
import { authorizeDatabase } from "@/modules/permissions/authorization.server";
import {
  consumeRateLimit,
  rateLimitRedirect,
  rateLimitRules,
} from "@/modules/rate-limit.server";
import { validatePollInput } from "@/modules/forum/content";
import { resolveQuoteTarget } from "@/modules/forum/quotes";

async function threadPageData(request: Request, env: Env, threadId: string) {
  const thread = await loadForumThread(env.DB, threadId);
  if (!thread) throw new Response("Not found", { status: 404 });
  const board = await loadForumBoard(env.DB, thread.boardId);
  if (!board) throw new Response("Not found", { status: 404 });

  const session = await getSession(request, env);
  const userId = session?.user.id ?? null;
  const cursorValue = new URL(request.url).searchParams.get("cursor");
  const cursor = decodeForumPostCursor(cursorValue);
  if (cursorValue !== null && !cursor) {
    throw new Response("Invalid cursor", { status: 400 });
  }
  const [
    canViewBoard,
    canViewPrivate,
    canReplyPermission,
    boardIsPrivate,
    editAny,
    deleteAny,
    canPin,
    canLock,
    subscription,
  ] = await Promise.all([
    canViewForumBoard(env.DB, board, userId),
    canViewPrivateForumContent(env.DB, board, userId),
    canReplyInForumBoard(env.DB, board, userId),
    isForumBoardWithinPrivateTree(env.DB, board.id),
    authorizeDatabase(env.DB, {
      userId,
      permission: "posts.edit_any",
      boardId: board.id,
    }),
    authorizeDatabase(env.DB, {
      userId,
      permission: "posts.delete_any",
      boardId: board.id,
    }),
    authorizeDatabase(env.DB, {
      userId,
      permission: "threads.pin",
      boardId: board.id,
    }),
    authorizeDatabase(env.DB, {
      userId,
      permission: "threads.lock",
      boardId: board.id,
    }),
    userId
      ? loadThreadSubscription(env.DB, userId, thread.id)
      : Promise.resolve(null),
  ]);
  const canReply = canReplyPermission && Boolean(session?.user.emailVerified);
  const requiresVerification = Boolean(session && !session.user.emailVerified);
  if (
    !canViewBoard ||
    (thread.firstPostVisibility === "private" && !canViewPrivate)
  ) {
    throw new Response("Not found", { status: 404 });
  }
  const posts = await listForumThreadPosts(
    env.DB,
    thread.id,
    boardIsPrivate || canViewPrivate,
    userId,
    cursor,
  );
  const postViews = await assembleForumPostViews(
    env.DB,
    env.APP_ORIGIN,
    posts.results,
    userId,
  );
  return {
    board,
    thread,
    posts: postViews,
    nextCursor: posts.nextCursor ?? null,
    session,
    canReply,
    requiresVerification,
    canEditAny: editAny.allowed,
    canDeleteAny: deleteAny.allowed,
    canPin: canPin.allowed,
    canLock: canLock.allowed,
    subscription,
  };
}

export async function loader({ params, request, context }: Route.LoaderArgs) {
  return threadPageData(request, context.cloudflare.env, params.threadId ?? "");
}

export async function action({ params, request, context }: Route.ActionArgs) {
  const session = await requireVerifiedSession(
    request,
    context.cloudflare.env,
  ).catch((error) => {
    if (error instanceof Response && error.status === 401) {
      throw redirect("/auth/login");
    }
    throw error;
  });

  const thread = await loadForumThread(
    context.cloudflare.env.DB,
    params.threadId ?? "",
  );
  if (!thread) throw new Response("Not found", { status: 404 });
  const board = await loadForumBoard(context.cloudflare.env.DB, thread.boardId);
  if (!board) throw new Response("Not found", { status: 404 });
  const [canView, canViewPrivate, canReply, boardIsPrivate] = await Promise.all(
    [
      canViewForumBoard(context.cloudflare.env.DB, board, session.user.id),
      canViewPrivateForumContent(
        context.cloudflare.env.DB,
        board,
        session.user.id,
      ),
      canReplyInForumBoard(context.cloudflare.env.DB, board, session.user.id),
      isForumBoardWithinPrivateTree(context.cloudflare.env.DB, board.id),
    ],
  );
  if (
    !canView ||
    (thread.firstPostVisibility === "private" && !canViewPrivate)
  ) {
    throw new Response("Not found", { status: 404 });
  }
  if (!canReply || thread.isLocked) {
    throw new Response("Forbidden", { status: 403 });
  }
  const limited = await consumeRateLimit(context.cloudflare.env.DB, {
    scope: "write",
    subject: session.user.id,
    rule: rateLimitRules.write,
  });
  if (!limited.allowed) {
    // Keep the form-post branch of rate limiting navigational: a 429 body has
    // nowhere to render, so bounce back to the page with `?error=` like PR #13.
    return rateLimitRedirect(request, limited.retryAfter);
  }

  const form = await request.formData();
  const input = validateReplyInput({
    markdown: String(form.get("markdown") ?? ""),
  });
  if (!input.ok) return data({ error: input.message }, { status: 400 });
  const attachments = validateAttachmentIds(form.getAll("attachmentIds"));
  if (!attachments.ok) {
    return data({ error: attachments.message }, { status: 400 });
  }
  const rawPollOptions = form
    .getAll("pollOptions")
    .map(String)
    .filter((value) => value.trim());
  const poll = rawPollOptions.length
    ? validatePollInput({
        options: rawPollOptions,
        multiple: form.get("pollMultiple") === "true",
        closesAt: String(form.get("pollClosesAt") || "") || null,
      })
    : null;
  if (poll && !poll.ok) return data({ error: poll.message }, { status: 400 });
  const rawQuoteUri = String(form.get("quoteUri") ?? "").trim();
  const rawQuotePostId = String(form.get("quotePostId") ?? "").trim();
  const quote = rawQuoteUri
    ? await resolveQuoteTarget(context.cloudflare.env.DB, {
        targetPostId: rawQuotePostId || null,
        targetUri: rawQuoteUri,
      })
    : null;
  if (quote && !quote.ok)
    return data({ error: quote.message }, { status: 400 });

  const rawReplyTo = String(form.get("replyTo") ?? "");
  const replyTo = rawReplyTo || thread.firstPostId;
  const parent = await context.cloudflare.env.DB.prepare(
    "SELECT id, thread_id AS threadId, state, visibility FROM posts WHERE id = ? LIMIT 1",
  )
    .bind(replyTo)
    .first<{
      id: string;
      threadId: string;
      state: string;
      visibility: string;
    }>();
  if (
    !parent ||
    parent.threadId !== thread.id ||
    parent.state !== "published" ||
    (parent.visibility === "private" && !canViewPrivate)
  ) {
    return data({ error: "回复目标不可用。" }, { status: 400 });
  }
  const visibility =
    boardIsPrivate || thread.firstPostVisibility === "private"
      ? "private"
      : "public";
  const postId = String(form.get("postId") || crypto.randomUUID());
  let created: Awaited<ReturnType<typeof createReply>>;
  try {
    created = await createReply(context.cloudflare.env.DB, {
      postId,
      revisionId: crypto.randomUUID(),
      threadId: thread.id,
      parentPostId: replyTo,
      authorUserId: session.user.id,
      markdown: input.value.markdown,
      attachmentIds: attachments.ids,
      visibility,
      ...(poll?.ok ? { poll: poll.value } : {}),
      ...(quote?.ok ? { quote: quote.quote } : {}),
      ...(visibility === "public"
        ? {
            federation: {
              eventId: crypto.randomUUID(),
              actorId: session.user.id,
              origin: context.cloudflare.env.APP_ORIGIN,
            },
          }
        : {}),
    });
  } catch (error) {
    console.error("Create reply failed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return data(
      {
        error:
          error instanceof Error ? error.message : "回复失败，请稍后重试。",
      },
      { status: 400 },
    );
  }
  // Returning the rendered post instead of redirecting to the thread means the
  // page is not server-rendered a second time just to append one reply. The
  // view goes through the same assembly the loader uses, so it is identical to
  // what a reload would produce.
  const view = await loadForumThreadPostView(
    context.cloudflare.env.DB,
    context.cloudflare.env.APP_ORIGIN,
    {
      threadId: thread.id,
      postId: created.postId,
      includePrivate: boardIsPrivate || canViewPrivate,
      viewerUserId: session.user.id,
    },
  );
  if (!view) {
    console.error("Reply created without a readable view", {
      threadId: thread.id,
      postId: created.postId,
    });
    return data({ error: "回复已发布，请刷新页面查看。" }, { status: 500 });
  }
  return data({ ok: true, post: view });
}

export function shouldRevalidate(
  args: Parameters<typeof shouldRevalidateAfterForumAction>[0],
) {
  return shouldRevalidateAfterForumAction(args);
}

type ReplyActionResult =
  | { ok: true; post: ForumPostView }
  | { error: string };

type QuoteTarget = { postId: string; uri: string; title: string };

type ComposerTarget = {
  replyTo: string;
  quote: QuoteTarget | null;
  /**
   * The reply that was published last when this target was chosen. Comparing
   * it with the latest published reply is what resets the composer after a
   * successful post, without an effect that would re-render immediately.
   */
  generation: string;
};

type ReplyUiState = {
  appendedPosts: ForumPostView[];
  notice: string | null;
  lastReplyId: string | null;
  submissionId: string;
};

type ReplyUiAction = {
  type: "replyCreated";
  post: ForumPostView;
  appendToPage: boolean;
  nextSubmissionId: string;
};

function replyUiReducer(
  state: ReplyUiState,
  action: ReplyUiAction,
): ReplyUiState {
  if (state.lastReplyId === action.post.id) return state;
  return {
    appendedPosts: action.appendToPage
      ? [...state.appendedPosts, action.post]
      : state.appendedPosts,
    notice: action.appendToPage ? null : "已发布，刷新页面后可看到。",
    lastReplyId: action.post.id,
    submissionId: action.nextSubmissionId,
  };
}

export default function ThreadPage({ loaderData }: Route.ComponentProps) {
  const {
    board,
    thread,
    posts,
    nextCursor,
    session,
    canReply,
    requiresVerification,
    canEditAny,
    canDeleteAny,
    canPin,
    canLock,
    subscription,
  } = loaderData;
  const replyFetcher = useFetcher<ReplyActionResult>();
  const [composerTarget, setComposerTarget] = useState<ComposerTarget>({
    replyTo: thread.firstPostId,
    quote: null,
    generation: "",
  });
  const [replyUi, dispatchReplyUi] = useReducer(replyUiReducer, {
    appendedPosts: [],
    notice: null,
    lastReplyId: null,
    submissionId: crypto.randomUUID(),
  });
  const [searchParams] = useSearchParams();
  const notice = searchParams.get("error");
  const draftKey = draftStorageKey(session?.user.id, `reply:${thread.id}`);
  // A new id per published reply keeps the action idempotent per attempt while
  // making sure the next reply is not treated as a duplicate of the last one.
  const { submissionId } = replyUi;
  const replyGeneration = replyUi.lastReplyId ?? "";
  const activeTarget: ComposerTarget =
    composerTarget.generation === replyGeneration
      ? composerTarget
      : {
          replyTo: thread.firstPostId,
          quote: null,
          generation: replyGeneration,
        };
  const { replyTo, quote: quoteTarget } = activeTarget;
  const chooseTarget = (next: { replyTo: string; quote: QuoteTarget | null }) =>
    setComposerTarget({ ...next, generation: replyGeneration });
  // A later revalidation (bookmark, moderation…) may already contain the
  // reply that was appended locally; render each post once.
  const appendedOnly = replyUi.appendedPosts.filter(
    (post) => !posts.some((loaded) => loaded.id === post.id),
  );
  const visiblePosts = appendedOnly.length ? [...posts, ...appendedOnly] : posts;
  const replyError =
    replyFetcher.data && "error" in replyFetcher.data
      ? replyFetcher.data.error
      : null;

  useEffect(() => {
    if (replyFetcher.state !== "idle") return;
    const result = replyFetcher.data;
    if (!result || !("post" in result)) return;
    // The redirect used to drop the saved draft; the fetcher keeps the page
    // mounted, so clearing the draft is the one external side effect left.
    clearLocalDraft(draftKey);
    // New posts sort last by published_at. Only the final page has room for
    // them; on an earlier page the reply belongs past the current slice, so it
    // is reported instead of inserted out of order.
    dispatchReplyUi({
      type: "replyCreated",
      post: result.post,
      appendToPage:
        nextCursor === null &&
        !posts.some((post) => post.id === result.post.id),
      nextSubmissionId: crypto.randomUUID(),
    });
  }, [draftKey, nextCursor, posts, replyFetcher.data, replyFetcher.state]);

  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <p className="text-muted-foreground text-sm">
        <Link
          className="hover:text-link-hover hover:underline"
          to={`/boards/${board.id}`}
        >
          {board.title}
        </Link>
      </p>
      <h1 className="mt-2 text-3xl font-semibold tracking-tight">
        {thread.title}
      </h1>
      {notice ? (
        <p
          role="alert"
          className="border-warning-border bg-warning-soft text-warning mt-4 rounded-md border px-4 py-3 text-sm"
        >
          {notice}
        </p>
      ) : null}
      {thread.isLocked ? (
        <p className="text-warning mt-3 text-sm">本主题已锁定。</p>
      ) : null}
      {thread.isPinned ? (
        <p className="text-link mt-2 text-sm">本主题已置顶。</p>
      ) : null}
      {session ? (
        <Form
          method="post"
          action={`/threads/${thread.id}/subscription`}
          className="mt-4 flex flex-wrap items-center gap-2 text-sm"
        >
          <select
            name="mode"
            defaultValue={subscription?.mode ?? "none"}
            className="rounded-md border px-2 py-1"
          >
            <option value="none">不订阅</option>
            <option value="all">订阅全部回复</option>
            <option value="mentions">仅被提及时</option>
          </select>
          <button className="hover:bg-muted rounded-md border px-3 py-1.5">
            保存订阅
          </button>
          <Link
            className="text-muted-foreground hover:underline"
            to="/settings/notifications"
          >
            管理通知设置
          </Link>
        </Form>
      ) : null}
      {session && (canPin || canLock) ? (
        <div className="mt-4 flex flex-wrap gap-3 text-sm">
          {canPin ? (
            <Form method="post" action={`/threads/${thread.id}/moderation`}>
              <input
                type="hidden"
                name="intent"
                value={thread.isPinned ? "unpin" : "pin"}
              />
              <button className="hover:bg-muted rounded-md border px-3 py-1.5">
                {thread.isPinned ? "取消置顶" : "置顶主题"}
              </button>
            </Form>
          ) : null}
          {canLock ? (
            <Form method="post" action={`/threads/${thread.id}/moderation`}>
              <input
                type="hidden"
                name="intent"
                value={thread.isLocked ? "unlock" : "lock"}
              />
              <button className="hover:bg-muted rounded-md border px-3 py-1.5">
                {thread.isLocked ? "解除锁定" : "锁定主题"}
              </button>
            </Form>
          ) : null}
        </div>
      ) : null}

      <ol className="mt-8 space-y-6">
        {visiblePosts.map((post) => (
          <li
            id={`post-${post.id}`}
            key={post.id}
            className="rounded-lg border p-5"
          >
            <p className="text-muted-foreground text-sm">
              {post.authorActorUri ? (
                <a className="hover:underline" href={post.authorActorUri}>
                  {post.authorName ?? post.authorActorUri}
                </a>
              ) : post.authorHandle ? (
                <Link
                  className="hover:underline"
                  to={`/users/${post.authorHandle}`}
                >
                  {post.authorName ?? `@${post.authorHandle}`}
                </Link>
              ) : (
                "未署名用户"
              )}
              <time className="ml-3" dateTime={post.publishedAt}>
                {post.publishedAt.slice(0, 16).replace("T", " ")}
              </time>
            </p>
            <article
              className="prose prose-slate mt-4 max-w-none"
              dangerouslySetInnerHTML={{ __html: post.renderedHtml }}
            />
            <MediaGallery attachments={post.attachments ?? []} />
            {post.quoteUri ? (
              <a
                className="bg-muted text-link mt-4 block rounded-md border p-3 text-sm hover:underline"
                href={post.quoteUri}
                rel="nofollow noopener"
                target="_blank"
              >
                引用：{post.quoteUri}
              </a>
            ) : null}
            {post.poll ? (
              <Form
                method="post"
                action={`/posts/${post.id}/poll/vote`}
                className="mt-4 rounded-md border p-4"
              >
                <p className="text-sm font-medium">
                  投票
                  {post.poll.closesAt
                    ? ` · 截止 ${post.poll.closesAt.slice(0, 16).replace("T", " ")}`
                    : ""}
                </p>
                <div className="mt-3 grid gap-2">
                  {post.poll.options.map((option) => (
                    <label
                      key={option.id}
                      className="flex items-center gap-2 text-sm"
                    >
                      <input
                        type={post.poll?.multiple ? "checkbox" : "radio"}
                        name="optionIds"
                        value={option.id}
                        disabled={!session || post.poll?.hasVoted}
                      />
                      <span>{option.label}</span>
                      {post.poll?.hasVoted ? (
                        <span className="text-muted-foreground">
                          ({option.votes})
                        </span>
                      ) : null}
                    </label>
                  ))}
                </div>
                {session && !post.poll.hasVoted ? (
                  <button className="hover:bg-muted mt-3 rounded-md border px-3 py-1.5 text-sm">
                    投票
                  </button>
                ) : null}
                {!session ? (
                  <p className="text-muted-foreground mt-3 text-xs">
                    登录后参与投票
                  </p>
                ) : null}
              </Form>
            ) : null}
            {post.parentPostId ? (
              <p className="text-muted-foreground mt-4 text-xs">
                回复{" "}
                <a
                  className="text-link hover:underline"
                  href={`/threads/${thread.id}#post-${post.parentPostId}`}
                >
                  #{post.parentPostId.slice(0, 8)}
                </a>
              </p>
            ) : null}
            {post.parentPostId && post.parentRenderedHtml ? (
              <a
                href={`#post-${post.parentPostId}`}
                className="border-border bg-muted text-foreground/80 mt-3 block rounded-md border-l-2 p-3 text-sm"
              >
                <span className="font-medium">
                  {post.parentAuthorName ?? post.parentAuthorHandle ?? "父回复"}
                </span>
                <span
                  className="ml-2 line-clamp-2"
                  dangerouslySetInnerHTML={{ __html: post.parentRenderedHtml }}
                />
              </a>
            ) : null}
            {post.parentPostId && !post.parentRenderedHtml ? (
              <p className="text-muted-foreground mt-3 text-xs">父回复不可见</p>
            ) : null}
            {session ? (
              <div className="post-actions">
                <LikeButton
                  key={`${post.id}-${post.likeCount}-${post.viewerLiked}`}
                  postId={post.id}
                  liked={post.viewerLiked}
                  count={post.likeCount}
                />
                <Form method="post" action={`/posts/${post.id}/bookmark`}>
                  <input
                    type="hidden"
                    name="bookmarked"
                    value={String(!post.viewerBookmarked)}
                  />
                  <button className="post-action">
                    {post.viewerBookmarked ? "取消收藏" : "收藏"}
                  </button>
                </Form>
                <div className="post-actions__reactions">
                  {(post.reactions ?? []).map((reaction) => (
                    <Form
                      key={reaction.emoji}
                      method="post"
                      action={`/posts/${post.id}/react`}
                    >
                      <input
                        type="hidden"
                        name="emoji"
                        value={reaction.emoji}
                      />
                      <button
                        className={`post-action post-action--pill ${reaction.viewerReacted ? "post-action--active" : ""}`}
                        title="切换反应"
                      >
                        {reaction.emoji} {reaction.count}
                      </button>
                    </Form>
                  ))}
                  <Form method="post" action={`/posts/${post.id}/react`}>
                    <input type="hidden" name="emoji" value="👍" />
                    <button
                      className="post-action post-action--pill"
                      title="添加赞"
                    >
                      👍
                    </button>
                  </Form>
                </div>
                <Form method="post" action={`/posts/${post.id}/boost`}>
                  <button className="post-action">Boost</button>
                </Form>
                <button
                  type="button"
                  disabled={!post.federationObjectId}
                  className="post-action"
                  onClick={() => {
                    if (!post.federationObjectId) return;
                    chooseTarget({
                      replyTo: post.id,
                      quote: {
                        postId: post.id,
                        uri: post.federationObjectId,
                        title: thread.title,
                      },
                    });
                    document
                      .getElementById("reply-composer")
                      ?.scrollIntoView({ behavior: "smooth" });
                  }}
                >
                  引用
                </button>
                <button
                  type="button"
                  className="post-action"
                  onClick={() => {
                    chooseTarget({ replyTo: post.id, quote: quoteTarget });
                    document
                      .getElementById("reply-composer")
                      ?.scrollIntoView({ behavior: "smooth" });
                  }}
                >
                  回复
                </button>
                {post.authorUserId !== null &&
                (post.authorUserId === session.user.id || canEditAny) ? (
                  <Link className="post-action" to={`/posts/${post.id}/edit`}>
                    编辑
                  </Link>
                ) : null}
                {session.user.emailVerified ? (
                  <details className="post-actions__report">
                    <summary className="post-action cursor-pointer">
                      举报
                    </summary>
                    <Form
                      method="post"
                      action={`/posts/${post.id}/report`}
                      className="mt-3 grid w-72 gap-2"
                    >
                      <label className="grid gap-1 text-xs">
                        原因
                        <textarea
                          required
                          name="reason"
                          maxLength={2000}
                          rows={3}
                          className="rounded-md border px-2 py-1.5 text-sm"
                        />
                      </label>
                      <button className="text-foreground hover:bg-muted w-fit rounded-md border px-3 py-1.5 text-sm">
                        提交举报
                      </button>
                    </Form>
                  </details>
                ) : (
                  <span className="text-muted-foreground text-sm">
                    验证邮箱后可举报
                  </span>
                )}
                {post.authorUserId !== null &&
                (post.authorUserId === session.user.id || canDeleteAny) ? (
                  <div className="post-actions__danger">
                    <Form method="post" action={`/posts/${post.id}/delete`}>
                      <button className="post-action post-action--danger">
                        删除
                      </button>
                    </Form>
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="text-muted-foreground mt-4 text-xs">
                点赞 {post.likeCount}
              </p>
            )}
          </li>
        ))}
      </ol>
      {loaderData.nextCursor ? (
        <Link
          className="text-link mt-5 inline-block text-sm hover:underline"
          to={`/threads/${thread.id}?cursor=${loaderData.nextCursor}`}
        >
          加载更多回复
        </Link>
      ) : null}

      {requiresVerification ? (
        <p className="border-warning-border bg-warning-soft text-warning mt-8 rounded-md border px-4 py-3 text-sm">
          请先验证邮箱后再回复或发起联邦互动。{" "}
          <Link
            className="font-medium underline"
            to={`/auth/verify?email=${encodeURIComponent(session?.user.email ?? "")}`}
          >
            重发验证邮件
          </Link>
        </p>
      ) : canReply && !thread.isLocked ? (
        <section className="mt-8 rounded-lg border p-5">
          <h2 className="font-semibold">回复主题</h2>
          {replyError ? (
            <p role="alert" className="text-destructive mt-3 text-sm">
              {replyError}
            </p>
          ) : null}
          {replyUi.notice ? (
            <p role="status" className="text-muted-foreground mt-3 text-sm">
              {replyUi.notice}
            </p>
          ) : null}
          <replyFetcher.Form
            key={replyGeneration || "initial"}
            method="post"
            id="reply-composer"
            className="mt-4 grid gap-4"
          >
            <input type="hidden" name="postId" value={submissionId} />
            <input type="hidden" name="replyTo" value={replyTo} />
            {quoteTarget ? (
              <>
                <input
                  type="hidden"
                  name="quotePostId"
                  value={quoteTarget.postId}
                />
                <input type="hidden" name="quoteUri" value={quoteTarget.uri} />
                <p className="border-primary/40 bg-muted text-foreground/80 rounded-md border-l-2 p-3 text-sm">
                  正在引用“{quoteTarget.title}”中的公开内容。{" "}
                  <button
                    type="button"
                    className="font-medium underline"
                    onClick={() => chooseTarget({ replyTo, quote: null })}
                  >
                    取消引用
                  </button>
                </p>
              </>
            ) : null}
            {replyTo !== thread.firstPostId ? (
              <p className="text-muted-foreground text-sm">
                正在回复 #{replyTo.slice(0, 8)}{" "}
                <button
                  type="button"
                  className="ml-2 underline"
                  onClick={() =>
                    chooseTarget({
                      replyTo: thread.firstPostId,
                      quote: quoteTarget,
                    })
                  }
                >
                  取消指定
                </button>
              </p>
            ) : null}
            <MarkdownEditor
              label="内容（Markdown）"
              rows={7}
              draftKey={draftKey}
            />
            <details className="rounded-md border p-3 text-sm">
              <summary className="cursor-pointer font-medium">添加投票</summary>
              <div className="mt-3 grid gap-2">
                <input
                  name="pollOptions"
                  placeholder="选项 1"
                  className="rounded-md border px-2 py-1.5"
                />
                <input
                  name="pollOptions"
                  placeholder="选项 2"
                  className="rounded-md border px-2 py-1.5"
                />
                <label className="flex items-center gap-2">
                  <input type="checkbox" name="pollMultiple" value="true" />
                  允许多选
                </label>
                <label className="grid gap-1">
                  截止时间
                  <input
                    type="datetime-local"
                    name="pollClosesAt"
                    className="rounded-md border px-2 py-1.5"
                  />
                </label>
              </div>
            </details>
            <button
              disabled={replyFetcher.state !== "idle"}
              className="bg-primary text-primary-foreground hover:bg-primary/90 w-fit rounded-md px-4 py-2 text-sm font-medium disabled:cursor-wait disabled:opacity-60"
            >
              {replyFetcher.state !== "idle" ? "正在发表…" : "发表回复"}
            </button>
          </replyFetcher.Form>
        </section>
      ) : session ? (
        <p className="text-muted-foreground mt-8 text-sm">
          您没有在此主题回复的权限。
        </p>
      ) : (
        <p className="text-muted-foreground mt-8 text-sm">
          <Link className="text-link hover:underline" to="/auth/login">
            登录
          </Link>
          后可参与讨论。
        </p>
      )}
    </main>
  );
}
