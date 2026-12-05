import {
  loadPostAttachments,
  loadRemoteObjectAttachments,
  mediaObjectPublicUrl,
  remoteAttachmentsToView,
  type MediaAttachmentView,
} from "@/modules/media";
import {
  listReactionSummaries,
  loadPollViews,
  loadQuoteUris,
  type PollView,
  type ReactionSummary,
} from "@/modules/forum/p2";
import {
  loadForumThreadPost,
  type ForumPost,
} from "@/modules/forum/read.server";

/**
 * A post as the thread page renders it. The loader and the reply action both
 * produce this shape through `assembleForumPostViews`, so a reply inserted
 * from the action response is indistinguishable from one rendered by a fresh
 * load.
 */
export type ForumPostView = ForumPost & {
  attachments: MediaAttachmentView[];
  poll: PollView | null;
  reactions: ReactionSummary[];
  quoteUri: string | null;
};

export async function assembleForumPostViews(
  database: D1Database,
  appOrigin: string,
  posts: readonly ForumPost[],
  viewerUserId: string | null,
): Promise<ForumPostView[]> {
  const attachmentMap = await loadPostAttachments(
    database,
    posts.map((post) => post.id),
  );
  const remoteObjectUris = posts
    .map((post) => post.federationObjectId)
    .filter((value): value is string => Boolean(value));
  const remoteAttachmentMap = await loadRemoteObjectAttachments(
    database,
    remoteObjectUris,
  );
  const postIds = posts.map((post) => post.id);
  const [pollViews, reactionSummaries, quoteUris] = await Promise.all([
    loadPollViews(database, postIds, viewerUserId),
    listReactionSummaries(database, postIds, viewerUserId),
    loadQuoteUris(database, postIds),
  ]);
  return Promise.all(
    posts.map(async (post) => {
      const local = (attachmentMap.get(post.id) ?? []).map((item) => ({
        id: item.id,
        url: mediaObjectPublicUrl(appOrigin, item.id),
        contentType: item.contentType,
        originalFilename: item.originalFilename,
        kind: item.kind as "image" | "document",
        byteSize: item.byteSize,
      }));
      const remote = post.federationObjectId
        ? remoteAttachmentsToView(
            remoteAttachmentMap.get(post.federationObjectId) ?? [],
          )
        : [];
      return {
        ...post,
        attachments: [...local, ...remote],
        poll: pollViews.get(post.id) ?? null,
        reactions: reactionSummaries.get(post.id) ?? [],
        quoteUri: quoteUris.get(post.id) ?? null,
      };
    }),
  );
}

/**
 * Load one post with the exact columns the thread list query returns, then run
 * the shared view assembly. Used by the reply action to hand the new post
 * back instead of redirecting into a second SSR pass.
 */
export async function loadForumThreadPostView(
  database: D1Database,
  appOrigin: string,
  input: {
    threadId: string;
    postId: string;
    includePrivate: boolean;
    viewerUserId: string | null;
  },
): Promise<ForumPostView | null> {
  const post = await loadForumThreadPost(database, {
    threadId: input.threadId,
    postId: input.postId,
    includePrivate: input.includePrivate,
    viewerActorId: input.viewerUserId,
  });
  if (!post) return null;
  const [view] = await assembleForumPostViews(
    database,
    appOrigin,
    [post],
    input.viewerUserId,
  );
  return view ?? null;
}
