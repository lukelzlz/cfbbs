import { describe, expect, it } from "vitest";

import {
  assembleForumPostViews,
  loadForumThreadPostView,
} from "@/modules/forum/posts/views.server";
import type { ForumPost } from "@/modules/forum/read.server";

type Row = Record<string, unknown>;

function viewDatabase(rows: {
  attachments?: Row[];
  polls?: Row[];
  pollOptions?: Row[];
  pollVotes?: Row[];
  reactions?: Row[];
  quotes?: Row[];
}) {
  const queries: string[] = [];
  return {
    queries,
    database: {
      prepare(sql: string) {
        queries.push(sql);
        return {
          bind() {
            return {
              all: async () => {
                if (sql.includes("FROM post_attachments"))
                  return { results: rows.attachments ?? [] };
                if (sql.includes("FROM remote_object_attachments"))
                  return { results: [] };
                if (sql.includes("FROM polls"))
                  return { results: rows.polls ?? [] };
                if (sql.includes("FROM poll_options"))
                  return { results: rows.pollOptions ?? [] };
                if (sql.includes("FROM poll_votes"))
                  return { results: rows.pollVotes ?? [] };
                if (sql.includes("FROM post_reactions"))
                  return { results: rows.reactions ?? [] };
                if (sql.includes("FROM post_quotes"))
                  return { results: rows.quotes ?? [] };
                throw new Error(`unexpected query: ${sql}`);
              },
            };
          },
        };
      },
    } as unknown as D1Database,
  };
}

const post: ForumPost = {
  id: "post-1",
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
  parentAuthorHandle: "bob",
  parentAuthorName: "Bob",
  parentRenderedHtml: "<p>parent</p>",
  parentPublishedAt: "2026-12-05T10:00:00.000Z",
  publishedAt: "2026-12-05T11:00:00.000Z",
  updatedAt: "2026-12-05T11:00:00.000Z",
};

describe("assembleForumPostViews", () => {
  it("adds the interactions the thread page renders to every post", async () => {
    const { database } = viewDatabase({
      attachments: [
        {
          postId: "post-1",
          id: "media-1",
          contentType: "image/png",
          originalFilename: "a.png",
          kind: "image",
          byteSize: 123,
        },
      ],
      polls: [{ postId: "post-1", multiple: 0, closesAt: null }],
      pollOptions: [
        { postId: "post-1", id: "option-1", label: "A", position: 0, votes: 2 },
      ],
      pollVotes: [{ postId: "post-1" }],
      reactions: [
        {
          postId: "post-1",
          emoji: "👍",
          customEmojiUrl: null,
          count: 1,
          viewerCount: 1,
        },
      ],
      quotes: [{ postId: "post-1", targetUri: "https://remote.test/note/1" }],
    });

    const [view] = await assembleForumPostViews(
      database,
      "https://bbs.test",
      [post],
      "user-1",
    );

    expect(view).toMatchObject({
      id: "post-1",
      renderedHtml: "<p>hello</p>",
      parentRenderedHtml: "<p>parent</p>",
      quoteUri: "https://remote.test/note/1",
      attachments: [
        {
          id: "media-1",
          url: "https://bbs.test/media/media-1",
          contentType: "image/png",
          originalFilename: "a.png",
          kind: "image",
          byteSize: 123,
        },
      ],
      poll: {
        postId: "post-1",
        multiple: false,
        closesAt: null,
        hasVoted: true,
        options: [{ id: "option-1", label: "A", position: 0, votes: 2 }],
      },
      reactions: [
        {
          emoji: "👍",
          count: 1,
          viewerReacted: true,
          customEmojiUrl: null,
        },
      ],
    });
  });

  it("returns empty interaction lists when a post has none", async () => {
    const { database } = viewDatabase({});

    const [view] = await assembleForumPostViews(
      database,
      "https://bbs.test",
      [post],
      null,
    );

    expect(view).toMatchObject({
      attachments: [],
      poll: null,
      reactions: [],
      quoteUri: null,
    });
  });
});

describe("loadForumThreadPostView", () => {
  function threadPostDatabase(postRow: Row, rows: Parameters<typeof viewDatabase>[0]) {
    const queries: string[] = [];
    return {
      queries,
      database: {
        prepare(sql: string) {
          queries.push(sql);
          const all = viewDatabase(rows).database.prepare(sql);
          return {
            bind() {
              return {
                first: async () =>
                  sql.includes("posts.thread_id = ? AND posts.id = ?")
                    ? postRow
                    : null,
                all: async () => {
                  const bound = all.bind() as {
                    all: () => Promise<{ results: Row[] }>;
                  };
                  return bound.all();
                },
              };
            },
          };
        },
      } as unknown as D1Database,
    };
  }

  it("returns the full thread-page shape for a single post", async () => {
    const postRow: Row = {
      ...post,
      likeCount: 3,
      viewerLiked: true,
      viewerBookmarked: true,
    };
    const { database, queries } = threadPostDatabase(postRow, {
      attachments: [
        {
          postId: "post-1",
          id: "media-1",
          contentType: "image/png",
          originalFilename: "a.png",
          kind: "image",
          byteSize: 123,
        },
      ],
      polls: [{ postId: "post-1", multiple: 0, closesAt: null }],
      pollOptions: [
        {
          postId: "post-1",
          id: "option-1",
          label: "A",
          position: 0,
          votes: 2,
        },
      ],
      pollVotes: [{ postId: "post-1" }],
      reactions: [
        {
          postId: "post-1",
          emoji: "👍",
          customEmojiUrl: null,
          count: 1,
          viewerCount: 1,
        },
      ],
      quotes: [{ postId: "post-1", targetUri: "https://remote.test/note/1" }],
    });

    const view = await loadForumThreadPostView(
      database,
      "https://bbs.test",
      {
        threadId: "thread-1",
        postId: "post-1",
        includePrivate: true,
        viewerUserId: "user-1",
      },
    );

    // The row query must project the same columns the thread list renders. If
    // `parentRenderedHtml` (or the moderation visibility guards) disappear
    // from the projection, the action's post stops matching a fresh load.
    const postQuery = queries.find((sql) =>
      sql.includes("posts.thread_id = ? AND posts.id = ?"),
    );
    expect(postQuery).toContain(
      "parent_post.rendered_html AS parentRenderedHtml",
    );
    expect(postQuery).toContain("posts.state = 'published'");
    expect(postQuery).toContain("federation_actors.blocked_at IS NULL");
    expect(postQuery).toContain("user_actor_preferences.user_id = ?");

    expect(view).toMatchObject({
      id: "post-1",
      visibility: "public",
      parentRenderedHtml: "<p>parent</p>",
      likeCount: 3,
      viewerLiked: true,
      viewerBookmarked: true,
      attachments: [
        {
          id: "media-1",
          url: "https://bbs.test/media/media-1",
          contentType: "image/png",
          originalFilename: "a.png",
          kind: "image",
          byteSize: 123,
        },
      ],
      poll: {
        postId: "post-1",
        multiple: false,
        closesAt: null,
        hasVoted: true,
        options: [{ id: "option-1", label: "A", position: 0, votes: 2 }],
      },
      reactions: [
        {
          emoji: "👍",
          count: 1,
          viewerReacted: true,
          customEmojiUrl: null,
        },
      ],
      quoteUri: "https://remote.test/note/1",
    });
  });
});
