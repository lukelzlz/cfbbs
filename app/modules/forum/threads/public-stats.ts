/**
 * Keeps `threads.public_reply_count` / `threads.public_last_activity_at` in
 * sync with the posts that the public home query can see: published, public
 * posts of the thread. The first post counts only towards the activity time,
 * never towards the reply count.
 *
 * Every write path that can change which replies are visible must run one of
 * these statements in the same batch as the change. The statements recompute
 * from `posts` instead of incrementing, so restore, delete, hide and
 * visibility transitions all converge on the same value and deleting the
 * newest reply rolls the activity timestamp back.
 */

export type PublicStatsStatement = {
  sql: string;
  params: readonly unknown[];
};

const publicReplyCountSql = `(
    SELECT COUNT(*)
    FROM posts
    WHERE posts.thread_id = threads.id
      AND posts.id != threads.first_post_id
      AND posts.visibility = 'public'
      AND posts.state = 'published'
  )`;

const publicLastActivitySql = `(
    SELECT MAX(posts.published_at)
    FROM posts
    WHERE posts.thread_id = threads.id
      AND posts.visibility = 'public'
      AND posts.state = 'published'
  )`;

function updateSql(where: string) {
  return `UPDATE threads SET public_reply_count = ${publicReplyCountSql}, public_last_activity_at = ${publicLastActivitySql}, updated_at = ? WHERE ${where}`;
}

export function refreshThreadPublicStats(
  threadId: string,
  updatedAt: string,
): PublicStatsStatement {
  return {
    sql: updateSql("id = ?"),
    params: [updatedAt, threadId],
  };
}

export function refreshPostThreadPublicStats(
  postId: string,
  updatedAt: string,
): PublicStatsStatement {
  return {
    sql: updateSql("id = (SELECT thread_id FROM posts WHERE id = ?)"),
    params: [updatedAt, postId],
  };
}

export function refreshRemoteActorThreadPublicStats(
  actorId: string,
  updatedAt: string,
): PublicStatsStatement {
  return {
    sql: updateSql(
      "id IN (SELECT DISTINCT thread_id FROM posts WHERE author_actor_id = ? AND origin = 'remote')",
    ),
    params: [updatedAt, actorId],
  };
}

export function refreshRemoteNoteThreadPublicStats(
  uri: string,
  actorUri: string,
  updatedAt: string,
): PublicStatsStatement {
  return {
    sql: updateSql(
      "id IN (SELECT thread_id FROM posts WHERE federation_object_id = ? AND author_actor_id = ? AND origin = 'remote')",
    ),
    params: [updatedAt, uri, actorUri],
  };
}

/** Used by the reconciliation test to refresh every thread at once. */
export function refreshAllThreadPublicStats(
  updatedAt: string,
): PublicStatsStatement {
  return { sql: updateSql("1 = 1"), params: [updatedAt] };
}

export function preparePublicStats(
  database: Pick<D1Database, "prepare">,
  statement: PublicStatsStatement,
) {
  return database.prepare(statement.sql).bind(...statement.params);
}
