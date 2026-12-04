import { createRequire } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  loadPublicHome,
  publicHomeQueries,
  type HomeSort,
} from "@/modules/forum/home/service";
import { refreshAllThreadPublicStats } from "@/modules/forum/threads/public-stats";

const require = createRequire(import.meta.url);
const { Miniflare } = await import(
  createRequire(require.resolve("wrangler")).resolve("miniflare")
);

type D1 = Awaited<ReturnType<InstanceType<typeof Miniflare>["getD1Database"]>>;
type Row = Record<string, unknown>;

// The query shipped before I2, kept here as the reference implementation.
const legacyTopicQuery = `
  SELECT
    threads.id,
    threads.board_id AS boardId,
    boards.title AS boardTitle,
    threads.title,
    threads.is_pinned AS isPinned,
    COALESCE(profiles.display_name, profiles.handle, '未署名用户') AS authorName,
    (
      SELECT COUNT(*)
      FROM posts AS reply
      WHERE reply.thread_id = threads.id
        AND reply.id != threads.first_post_id
        AND reply.visibility = 'public'
        AND reply.state = 'published'
    ) AS replyCount,
    (
      SELECT MAX(activity_post.published_at)
      FROM posts AS activity_post
      WHERE activity_post.thread_id = threads.id
        AND activity_post.visibility = 'public'
        AND activity_post.state = 'published'
    ) AS activityAt
  FROM threads
  INNER JOIN boards ON boards.id = threads.board_id
  INNER JOIN posts AS first_post ON first_post.id = threads.first_post_id
  LEFT JOIN profiles ON profiles.user_id = first_post.author_user_id
  WHERE boards.visibility = 'public'
    AND first_post.origin = 'local'
    AND first_post.visibility = 'public'
    AND first_post.state = 'published'
    AND NOT EXISTS (
      SELECT 1
      FROM board_closure AS path
      INNER JOIN boards AS ancestor ON ancestor.id = path.ancestor_id
      WHERE path.descendant_id = boards.id
        AND ancestor.visibility != 'public'
    )
`;

function legacyQueryFor(sort: HomeSort, limit: number) {
  const unreplied =
    sort === "unreplied"
      ? `
  AND NOT EXISTS (
    SELECT 1
    FROM posts AS reply
    WHERE reply.thread_id = threads.id
      AND reply.id != threads.first_post_id
      AND reply.visibility = 'public'
      AND reply.state = 'published'
  )`
      : "";
  const order =
    sort === "active"
      ? "ORDER BY threads.is_pinned DESC, replyCount DESC, activityAt DESC, threads.id DESC"
      : "ORDER BY threads.is_pinned DESC, activityAt DESC, threads.id DESC";
  return `${legacyTopicQuery}${unreplied}\n${order}\nLIMIT ${limit}`;
}

async function openDatabase() {
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    d1Databases: { DB: "home-parity" },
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

describe("public home parity", () => {
  let mf: InstanceType<typeof Miniflare>;
  let db: D1;

  beforeAll(async () => {
    ({ mf, db } = await openDatabase());
    const iso = (minutes: number) =>
      new Date(Date.UTC(2026, 0, 1) + minutes * 60_000).toISOString();
    const statements = [
      "INSERT INTO boards (id, parent_id, slug, title, description, mode, visibility, sort_order, created_at, updated_at) VALUES ('general', NULL, 'general', '综合讨论', '', 'posting', 'public', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');",
      "INSERT INTO board_closure (ancestor_id, descendant_id, depth) VALUES ('general', 'general', 0);",
      "INSERT INTO user (id, name, email, email_verified, username, display_username, status, created_at, updated_at) VALUES ('user-1', '作者', 'author@example.test', 1, 'author', 'author', 'active', 1767225600, 1767225600);",
      "INSERT INTO profiles (user_id, handle, display_name, bio, avatar_url, created_at, updated_at) VALUES ('user-1', 'author', '作者', '', NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');",
    ];
    const random = mulberry32(7);
    for (let thread = 0; thread < 120; thread += 1) {
      const threadId = `thread-${thread}`;
      const firstPostId = `${threadId}-0`;
      const firstVisibility = random() < 0.1 ? "private" : "public";
      const firstState = random() < 0.08 ? "deleted" : "published";
      statements.push(
        `INSERT INTO threads (id, board_id, title, first_post_id, is_pinned, is_locked, post_count, last_activity_at, created_at, updated_at) VALUES ('${threadId}', 'general', '主题 ${thread}', '${firstPostId}', ${thread % 11 === 0 ? 1 : 0}, 0, 1, '${iso(thread)}', '${iso(thread)}', '${iso(thread)}');`,
        `INSERT INTO posts (id, thread_id, parent_post_id, author_user_id, author_actor_id, origin, state, visibility, markdown, rendered_html, federation_object_id, published_at, updated_at, deleted_at) VALUES ('${firstPostId}', '${threadId}', NULL, 'user-1', NULL, 'local', '${firstState}', '${firstVisibility}', 'body', '<p>body</p>', NULL, '${iso(thread)}', '${iso(thread)}', NULL);`,
      );
      const replyTotal = Math.floor(random() * 12);
      for (let reply = 1; reply <= replyTotal; reply += 1) {
        const visibility = random() < 0.2 ? "private" : "public";
        const state =
          random() < 0.2 ? "deleted" : random() < 0.1 ? "hidden" : "published";
        statements.push(
          `INSERT INTO posts (id, thread_id, parent_post_id, author_user_id, author_actor_id, origin, state, visibility, markdown, rendered_html, federation_object_id, published_at, updated_at, deleted_at) VALUES ('${threadId}-${reply}', '${threadId}', '${firstPostId}', 'user-1', NULL, 'local', '${state}', '${visibility}', 'body', '<p>body</p>', NULL, '${iso(thread * 100 + reply)}', '${iso(thread * 100 + reply)}', NULL);`,
        );
      }
    }
    for (let index = 0; index < statements.length; index += 500) {
      await db.exec(statements.slice(index, index + 500).join("\n"));
    }
    const refresh = refreshAllThreadPublicStats(iso(10_000));
    await db
      .prepare(refresh.sql)
      .bind(...refresh.params)
      .run();
  }, 60_000);

  afterAll(async () => {
    await mf?.dispose();
  });

  for (const sort of ["latest", "active", "unreplied"] as HomeSort[]) {
    const nextQuery =
      sort === "latest"
        ? publicHomeQueries.publicTopicQuery
        : sort === "active"
          ? publicHomeQueries.activeTopicQuery
          : publicHomeQueries.unrepliedTopicQuery;
    it(`matches the legacy correlated-subquery query for ${sort}`, async () => {
      const legacy = await db.prepare(legacyQueryFor(sort, 1000)).all<Row>();
      const next = await db
        .prepare(nextQuery.replace("LIMIT 50", "LIMIT 1000"))
        .all<Row>();

      expect(next.results).toEqual(legacy.results);

      const page = await loadPublicHome(
        {
          prepare(query: string) {
            return {
              async all() {
                return db.prepare(query).all<Row>();
              },
            };
          },
        } as unknown as D1Database,
        sort,
      );
      expect(page.topics.map((topic) => topic.id)).toEqual(
        legacy.results.slice(0, 50).map((row) => row.id),
      );
    });
  }
});
