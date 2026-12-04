/**
 * Measures D1 rows read for the public home query, then for the candidate
 * query that reads `threads.post_count` / `threads.last_activity_at` instead
 * of the two correlated subqueries.
 *
 * Runs against a throwaway local D1 (miniflare) populated with the real
 * drizzle migrations. `rows_read` in miniflare D1 is a local simulation of
 * D1's billed rows read; use it for relative comparisons only.
 *
 * Usage: node scripts/measure-home-rows-read.mts
 */
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { join } from "node:path";

import {
  loadPublicHome,
  publicHomeQueries,
  type HomeSort,
} from "../app/modules/forum/home/service.ts";

const require = createRequire(import.meta.url);
const { Miniflare } = await import(
  createRequire(require.resolve("wrangler")).resolve("miniflare")
);

const THREAD_COUNT = 300;
const REPLIES_PER_THREAD = 20;

type Row = Record<string, unknown>;
type D1 = Awaited<ReturnType<InstanceType<typeof Miniflare>["getD1Database"]>>;

const queryFor: Record<HomeSort, string> = {
  latest: publicHomeQueries.publicTopicQuery,
  active: publicHomeQueries.activeTopicQuery,
  unreplied: publicHomeQueries.unrepliedTopicQuery,
};

function iso(offsetMinutes: number) {
  return new Date(Date.UTC(2026, 0, 1) + offsetMinutes * 60_000).toISOString();
}

function recordingDatabase(db: D1) {
  const rowsRead: number[] = [];
  const proxy = {
    prepare(sql: string) {
      const statement = db.prepare(sql);
      return {
        async all() {
          const result = await statement.all();
          rowsRead.push(result.meta.rows_read ?? 0);
          return result;
        },
      };
    },
  };
  return { proxy, rowsRead };
}

function denormalized(query: string) {
  return query
    .replace(
      /\(\s*SELECT COUNT\(\*\)[\s\S]*?\) AS replyCount/,
      "MAX(threads.post_count - 1, 0) AS replyCount",
    )
    .replace(
      /\(\s*SELECT MAX\(activity_post\.published_at\)[\s\S]*?\) AS activityAt/,
      "threads.last_activity_at AS activityAt",
    );
}

function seedSql(includeDirty: boolean) {
  const statements: string[] = [
    "INSERT INTO boards (id, parent_id, slug, title, description, mode, visibility, sort_order, created_at, updated_at) VALUES ('general', NULL, 'general', '综合讨论', '', 'posting', 'public', 0, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');",
    "INSERT INTO board_closure (ancestor_id, descendant_id, depth) VALUES ('general', 'general', 0);",
    "INSERT INTO user (id, name, email, email_verified, username, display_username, status, created_at, updated_at) VALUES ('user-1', '作者', 'author@example.test', 1, 'author', 'author', 'active', 1767225600, 1767225600);",
    "INSERT INTO profiles (user_id, handle, display_name, bio, avatar_url, created_at, updated_at) VALUES ('user-1', 'author', '作者', '', NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');",
  ];
  let minute = 0;
  for (let t = 0; t < THREAD_COUNT; t += 1) {
    const threadId = `thread-${t}`;
    const title = `主题 ${t}`;
    const firstPostId = `post-${t}-0`;
    const threadStart = iso(minute);
    minute += 1;
    statements.push(
      `INSERT INTO threads (id, board_id, title, first_post_id, is_pinned, is_locked, post_count, last_activity_at, created_at, updated_at) VALUES ('${threadId}', 'general', '${title}', '${firstPostId}', 0, 0, ${REPLIES_PER_THREAD + 1}, '${iso(minute + REPLIES_PER_THREAD + 1)}', '${threadStart}', '${iso(minute + REPLIES_PER_THREAD + 1)}');`,
    );
    for (let p = 0; p <= REPLIES_PER_THREAD; p += 1) {
      minute += 1;
      const at = iso(minute);
      statements.push(
        `INSERT INTO posts (id, thread_id, parent_post_id, author_user_id, author_actor_id, origin, state, visibility, markdown, rendered_html, federation_object_id, published_at, updated_at, deleted_at) VALUES ('post-${t}-${p}', '${threadId}', ${p === 0 ? "NULL" : `'post-${t}-0'`}, 'user-1', NULL, 'local', 'published', 'public', 'body ${p}', '<p>body ${p}</p>', NULL, '${at}', '${at}', NULL);`,
      );
    }
  }
  if (!includeDirty) return statements.join("\n");

  // Rows that production write paths leave behind: the denormalized columns
  // and the live aggregate disagree.
  const pushThread = (
    id: string,
    title: string,
    firstPostId: string,
    postCount: number,
    lastActivityAt: string,
    createdAt: string,
  ) => {
    statements.push(
      `INSERT INTO threads (id, board_id, title, first_post_id, is_pinned, is_locked, post_count, last_activity_at, created_at, updated_at) VALUES ('${id}', 'general', '${title}', '${firstPostId}', 0, 0, ${postCount}, '${lastActivityAt}', '${createdAt}', '${lastActivityAt}');`,
    );
  };
  const pushPost = (
    id: string,
    threadId: string,
    parentPostId: string | null,
    origin: string,
    state: string,
    visibility: string,
    publishedAt: string,
    deletedAt: string | null = null,
  ) => {
    statements.push(
      `INSERT INTO posts (id, thread_id, parent_post_id, author_user_id, author_actor_id, origin, state, visibility, markdown, rendered_html, federation_object_id, published_at, updated_at, deleted_at) VALUES ('${id}', '${threadId}', ${parentPostId ? `'${parentPostId}'` : "NULL"}, ${origin === "remote" ? "NULL" : "'user-1'"}, ${origin === "remote" ? "'actor-remote'" : "NULL"}, '${origin}', '${state}', '${visibility}', 'body', '<p>body</p>', NULL, '${publishedAt}', '${publishedAt}', ${deletedAt ? `'${deletedAt}'` : "NULL"});`,
    );
  };

  // A private reply raises post_count but must not raise replyCount/activity.
  pushThread(
    "thread-private",
    "含私密回复",
    "post-private-0",
    3,
    iso(102),
    iso(100),
  );
  pushPost(
    "post-private-0",
    "thread-private",
    null,
    "local",
    "published",
    "public",
    iso(100),
  );
  pushPost(
    "post-private-1",
    "thread-private",
    "post-private-0",
    "local",
    "published",
    "public",
    iso(101),
  );
  pushPost(
    "post-private-2",
    "thread-private",
    "post-private-0",
    "local",
    "published",
    "private",
    iso(102),
  );

  // Deleting the newest reply decrements post_count but leaves last_activity_at
  // at the deleted reply's time, so the thread jumps to the top of "latest".
  pushThread(
    "thread-deleted",
    "最新回复已删除",
    "post-deleted-0",
    2,
    iso(9000),
    iso(200),
  );
  pushPost(
    "post-deleted-0",
    "thread-deleted",
    null,
    "local",
    "published",
    "public",
    iso(200),
  );
  pushPost(
    "post-deleted-1",
    "thread-deleted",
    "post-deleted-0",
    "local",
    "published",
    "public",
    iso(201),
  );
  pushPost(
    "post-deleted-2",
    "thread-deleted",
    "post-deleted-0",
    "local",
    "deleted",
    "public",
    iso(9000),
    iso(9002),
  );

  // Hiding a remote post (actor block) leaves both columns untouched.
  pushThread(
    "thread-hidden",
    "被隐藏的远程回复",
    "post-hidden-0",
    3,
    iso(9001),
    iso(300),
  );
  pushPost(
    "post-hidden-0",
    "thread-hidden",
    null,
    "local",
    "published",
    "public",
    iso(300),
  );
  pushPost(
    "post-hidden-1",
    "thread-hidden",
    "post-hidden-0",
    "local",
    "published",
    "public",
    iso(301),
  );
  pushPost(
    "post-hidden-2",
    "thread-hidden",
    "post-hidden-0",
    "remote",
    "hidden",
    "public",
    iso(9001),
  );
  return statements.join("\n");
}

async function openDatabase(includeDirty: boolean) {
  const mf = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok') } }",
    d1Databases: { DB: "home-rows-read" },
  });
  const db = await mf.getD1Database("DB");
  const migrations = (await readdir("drizzle"))
    .filter((name) => name.endsWith(".sql"))
    .sort();
  for (const name of migrations) {
    const sql = await readFile(join("drizzle", name), "utf8");
    for (const chunk of sql.split("--> statement-breakpoint")) {
      const statement = chunk.trim();
      if (!statement) continue;
      await db.prepare(statement).run();
    }
  }
  const statements = seedSql(includeDirty).split("\n");
  for (let index = 0; index < statements.length; index += 500) {
    await db.exec(statements.slice(index, index + 500).join("\n"));
  }
  return { mf, db };
}

async function compare(query: string, db: D1) {
  const full = query.replace("LIMIT 50", "LIMIT 1000");
  const current = (await db.prepare(full).all()) as { results: Row[] };
  const candidate = (await db.prepare(denormalized(full)).all()) as {
    results: Row[];
  };
  const byId = new Map(
    candidate.results.map((row) => [String(row.id), row] as const),
  );
  const mismatches = current.results.flatMap((row) => {
    const other = byId.get(String(row.id));
    if (!other) return [];
    const fields = ["replyCount", "activityAt"].filter(
      (field) => row[field] !== other[field],
    );
    return fields.length ? [{ id: row.id, fields }] : [];
  });
  const currentOrder = current.results.map((row) => row.id);
  const candidateOrder = candidate.results.map((row) => row.id);
  return {
    comparedThreads: currentOrder.length,
    fieldMismatches: mismatches,
    orderMatches:
      JSON.stringify(currentOrder) === JSON.stringify(candidateOrder),
  };
}

async function main() {
  const dirty = await openDatabase(true);
  const rowsRead: Record<string, Row> = {};
  for (const sort of ["latest", "active", "unreplied"] as HomeSort[]) {
    const current = recordingDatabase(dirty.db);
    await loadPublicHome(current.proxy as never, sort);
    // loadPublicHome runs the board query and the topic query in parallel.
    const [boardRows, currentTopicRows] = current.rowsRead;
    const candidate = await dirty.db
      .prepare(denormalized(queryFor[sort]))
      .all();
    const candidateRows = boardRows + candidate.meta.rows_read;
    rowsRead[sort] = {
      currentRowsRead: boardRows + currentTopicRows,
      candidateRowsRead: candidateRows,
      ratio: Number(
        ((boardRows + currentTopicRows) / candidateRows).toFixed(2),
      ),
    };
  }
  const dirtyEquivalence = await compare(queryFor.latest, dirty.db);
  await dirty.mf.dispose();

  const clean = await openDatabase(false);
  const cleanEquivalence = await compare(queryFor.latest, clean.db);
  await clean.mf.dispose();

  console.log(
    JSON.stringify(
      {
        dataset: {
          normalThreads: THREAD_COUNT,
          repliesPerThread: REPLIES_PER_THREAD,
          posts: THREAD_COUNT * (REPLIES_PER_THREAD + 1),
        },
        rowsRead,
        equivalenceOnCleanData: cleanEquivalence,
        equivalenceOnDirtyData: {
          dirtyThreads: 3,
          ...dirtyEquivalence,
        },
      },
      null,
      2,
    ),
  );
}

await main();
