import { createRequire } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createReply } from "@/modules/forum/posts/service";
import {
  softDeleteLocalPost,
  softDeletePost,
} from "@/modules/forum/posts/lifecycle";
import { createThread } from "@/modules/forum/threads/service";
import {
  refreshAllThreadPublicStats,
  refreshThreadPublicStats,
} from "@/modules/forum/threads/public-stats";
import {
  remoteNoteDeleteStatements,
  remoteThreadReplyStatements,
} from "@/modules/federation/remote-note";
import { blockRemoteActor } from "@/modules/moderation/actor-block";

const require = createRequire(import.meta.url);
const { Miniflare } = await import(
  createRequire(require.resolve("wrangler")).resolve("miniflare")
);

type D1 = Awaited<ReturnType<InstanceType<typeof Miniflare>["getD1Database"]>>;

const now = () => new Date().toISOString();

async function openDatabase() {
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    d1Databases: { DB: "thread-public-stats" },
  });
  const db: D1 = await mf.getD1Database("DB");
  const migrations = (await readdir("drizzle"))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of migrations) {
    const sql = await readFile(join("drizzle", name), "utf8");
    for (const chunk of sql.split("--> statement-breakpoint")) {
      const statement = chunk.trim();
      if (statement) await db.prepare(statement).run();
    }
  }
  return { mf, db };
}

const baseSeed = `
INSERT INTO boards (id, parent_id, slug, title, description, mode, visibility, sort_order, created_at, updated_at) VALUES ('general', NULL, 'general', '综合讨论', '', 'posting', 'public', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
INSERT INTO board_closure (ancestor_id, descendant_id, depth) VALUES ('general', 'general', 0);
INSERT INTO user (id, name, email, email_verified, username, display_username, status, created_at, updated_at) VALUES ('user-1', '作者', 'author@example.test', 1, 'author', 'author', 'active', 1767225600, 1767225600);
INSERT INTO profiles (user_id, handle, display_name, bio, avatar_url, created_at, updated_at) VALUES ('user-1', 'author', '作者', '', NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
INSERT INTO federation_actors (id, uri, handle, inbox_url, shared_inbox_url, outbox_url, followers_url, public_key_pem, name, summary_html, avatar_url, is_local, blocked_at, last_fetched_at, created_at, updated_at) VALUES ('user-1', 'https://bbs.example.test/users/author', 'author', 'https://bbs.example.test/inbox', NULL, NULL, NULL, 'pem-local', '作者', '', NULL, 1, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
INSERT INTO federation_actors (id, uri, handle, inbox_url, shared_inbox_url, outbox_url, followers_url, public_key_pem, name, summary_html, avatar_url, is_local, blocked_at, last_fetched_at, created_at, updated_at) VALUES ('https://remote.example/users/bob', 'https://remote.example/users/bob', 'bob@remote.example', 'https://remote.example/inbox', NULL, NULL, NULL, 'pem-remote', 'Bob', '', NULL, 0, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
`;

const publication = {
  eventId: "event-1",
  actorId: "user-1",
  origin: "https://bbs.example.test",
};

async function readStats(db: D1, threadId: string) {
  return db
    .prepare(
      "SELECT public_reply_count AS replyCount, public_last_activity_at AS activityAt FROM threads WHERE id = ?",
    )
    .bind(threadId)
    .first<{ replyCount: number; activityAt: string | null }>();
}

describe("thread public stats", () => {
  let mf: InstanceType<typeof Miniflare>;
  let db: D1;

  beforeAll(async () => {
    ({ mf, db } = await openDatabase());
    await db.exec(baseSeed);
  }, 60_000);

  afterAll(async () => {
    await mf?.dispose();
  });

  it("tracks public replies through create, delete, restore, private and block paths", async () => {
    await createThread(db as unknown as D1Database, {
      threadId: "thread-1",
      postId: "post-1",
      revisionId: "revision-1",
      boardId: "general",
      authorUserId: "user-1",
      title: "主题",
      markdown: "首帖",
      visibility: "public",
      federation: publication,
    });

    const first = await readStats(db, "thread-1");
    expect(first?.replyCount).toBe(0);
    expect(first?.activityAt).toBeTruthy();

    for (const index of [2, 3, 4]) {
      await createReply(db as unknown as D1Database, {
        postId: `post-${index}`,
        revisionId: `revision-${index}`,
        threadId: "thread-1",
        parentPostId: "post-1",
        authorUserId: "user-1",
        markdown: `回复 ${index}`,
        visibility: "public",
        federation: { ...publication, eventId: `event-${index}` },
      });
    }
    expect((await readStats(db, "thread-1"))?.replyCount).toBe(3);

    await softDeleteLocalPost(db as unknown as D1Database, {
      postId: "post-4",
      threadId: "thread-1",
      authorUserId: "user-1",
      visibility: "public",
      federation: { ...publication, eventId: "event-delete-4" },
    });
    const afterDelete = await readStats(db, "thread-1");
    expect(afterDelete?.replyCount).toBe(2);
    const newestRemaining = await db
      .prepare(
        "SELECT MAX(published_at) AS activityAt FROM posts WHERE thread_id = 'thread-1' AND visibility = 'public' AND state = 'published'",
      )
      .first<{ activityAt: string }>();
    expect(afterDelete?.activityAt).toBe(newestRemaining?.activityAt);

    const note = {
      uri: "https://remote.example/notes/1",
      actorUri: "https://remote.example/users/bob",
      inReplyToUri: "https://bbs.example.test/objects/post-1",
      contentHtml: "<p>远程回复</p>",
      publishedAt: "2026-12-05T00:00:00.000Z",
      updatedAt: null,
    };
    const store = async () => {
      const statements = remoteThreadReplyStatements(
        {
          ...note,
          postId: "remote-post-1",
          threadId: "thread-1",
          parentPostId: "post-1",
        },
        now(),
      );
      await db.batch(
        statements.map((statement) =>
          db.prepare(statement.sql).bind(...statement.params),
        ),
      );
    };
    await store();
    expect((await readStats(db, "thread-1"))?.replyCount).toBe(3);

    const deleteNote = async () => {
      const statements = remoteNoteDeleteStatements(
        { uri: note.uri, actorUri: note.actorUri },
        now(),
      );
      await db.batch(
        statements.map((statement) =>
          db.prepare(statement.sql).bind(...statement.params),
        ),
      );
    };
    await deleteNote();
    expect((await readStats(db, "thread-1"))?.replyCount).toBe(2);

    await store();
    expect((await readStats(db, "thread-1"))?.replyCount).toBe(3);

    await createReply(db as unknown as D1Database, {
      postId: "post-private",
      revisionId: "revision-private",
      threadId: "thread-1",
      parentPostId: "post-1",
      authorUserId: "user-1",
      markdown: "私密回复",
      visibility: "private",
    });
    expect((await readStats(db, "thread-1"))?.replyCount).toBe(3);

    await blockRemoteActor(db as unknown as D1Database, {
      actorId: "https://remote.example/users/bob",
      moderatorUserId: "user-1",
      auditId: "audit-block-1",
    });
    expect((await readStats(db, "thread-1"))?.replyCount).toBe(2);
  }, 30_000);

  it("softDeletePost refreshes the thread even without the caller knowing it", async () => {
    await createThread(db as unknown as D1Database, {
      threadId: "thread-2",
      postId: "thread-2-post-1",
      revisionId: "thread-2-revision-1",
      boardId: "general",
      authorUserId: "user-1",
      title: "第二主题",
      markdown: "首帖",
      visibility: "public",
      federation: { ...publication, eventId: "event-thread-2" },
    });
    await createReply(db as unknown as D1Database, {
      postId: "thread-2-post-2",
      revisionId: "thread-2-revision-2",
      threadId: "thread-2",
      parentPostId: "thread-2-post-1",
      authorUserId: "user-1",
      markdown: "回复",
      visibility: "public",
      federation: { ...publication, eventId: "event-thread-2-reply" },
    });
    expect((await readStats(db, "thread-2"))?.replyCount).toBe(1);

    await softDeletePost(db as unknown as D1Database, "thread-2-post-2");
    expect((await readStats(db, "thread-2"))?.replyCount).toBe(0);
  }, 30_000);

  it("reconciles with the legacy correlated subqueries on random data", async () => {
    const random = mulberry32(42);
    const statements: string[] = [];
    const iso = (minutes: number) =>
      new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString();

    for (let thread = 0; thread < 80; thread += 1) {
      const threadId = `random-thread-${thread}`;
      const firstPostId = `${threadId}-0`;
      const firstVisibility = random() < 0.15 ? "private" : "public";
      const firstState = random() < 0.05 ? "deleted" : "published";
      statements.push(
        `INSERT INTO threads (id, board_id, title, first_post_id, is_pinned, is_locked, post_count, last_activity_at, created_at, updated_at) VALUES ('${threadId}', 'general', 't${thread}', '${firstPostId}', 0, 0, 1, '${iso(thread)}', '${iso(thread)}', '${iso(thread)}');`,
        `INSERT INTO posts (id, thread_id, parent_post_id, author_user_id, author_actor_id, origin, state, visibility, markdown, rendered_html, federation_object_id, published_at, updated_at, deleted_at) VALUES ('${firstPostId}', '${threadId}', NULL, 'user-1', NULL, 'local', '${firstState}', '${firstVisibility}', 'body', '<p>body</p>', NULL, '${iso(thread)}', '${iso(thread)}', NULL);`,
      );
      const replyTotal = Math.floor(random() * 16);
      for (let reply = 1; reply <= replyTotal; reply += 1) {
        const visibility = random() < 0.25 ? "private" : "public";
        const state =
          random() < 0.2 ? "deleted" : random() < 0.15 ? "hidden" : "published";
        statements.push(
          `INSERT INTO posts (id, thread_id, parent_post_id, author_user_id, author_actor_id, origin, state, visibility, markdown, rendered_html, federation_object_id, published_at, updated_at, deleted_at) VALUES ('${threadId}-${reply}', '${threadId}', '${firstPostId}', 'user-1', NULL, 'local', '${state}', '${visibility}', 'body', '<p>body</p>', NULL, '${iso(thread * 100 + reply)}', '${iso(thread * 100 + reply)}', NULL);`,
        );
      }
    }
    for (let index = 0; index < statements.length; index += 500) {
      await db.exec(statements.slice(index, index + 500).join("\n"));
    }

    const refresh = refreshAllThreadPublicStats(now());
    await db
      .prepare(refresh.sql)
      .bind(...refresh.params)
      .run();

    const mismatches = await db
      .prepare(
        `SELECT threads.id FROM threads
         WHERE threads.public_reply_count IS NOT (
             SELECT COUNT(*) FROM posts
             WHERE posts.thread_id = threads.id
               AND posts.id != threads.first_post_id
               AND posts.visibility = 'public'
               AND posts.state = 'published'
           )
           OR threads.public_last_activity_at IS NOT (
             SELECT MAX(posts.published_at) FROM posts
             WHERE posts.thread_id = threads.id
               AND posts.visibility = 'public'
               AND posts.state = 'published'
           )`,
      )
      .all<{ id: string }>();
    expect(mismatches.results).toEqual([]);

    const sample = await db
      .prepare(
        "SELECT COUNT(*) AS total FROM threads WHERE public_reply_count > 0",
      )
      .first<{ total: number }>();
    expect(sample?.total).toBeGreaterThan(0);
  }, 60_000);

  it("recomputes a single thread in place", async () => {
    const refresh = refreshThreadPublicStats("thread-1", now());
    await db
      .prepare(refresh.sql)
      .bind(...refresh.params)
      .run();
    expect((await readStats(db, "thread-1"))?.replyCount).toBe(2);
  });
});

function mulberry32(seed: number) {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}
