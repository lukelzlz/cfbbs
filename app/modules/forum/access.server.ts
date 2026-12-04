import type { ForumBoard } from "./read.server";
import { authorizeDatabase } from "@/modules/permissions/authorization.server";

export async function isForumBoardWithinPrivateTree(
  database: D1Database,
  boardId: string,
) {
  const privateAncestor = await database
    .prepare(
      "SELECT 1 AS privateAncestor FROM board_closure AS path INNER JOIN boards AS ancestor ON ancestor.id = path.ancestor_id WHERE path.descendant_id = ? AND ancestor.visibility = 'private' LIMIT 1",
    )
    .bind(boardId)
    .first<{ privateAncestor: number }>();
  return privateAncestor !== null;
}

export async function canViewForumBoard(
  database: D1Database,
  board: ForumBoard,
  userId: string | null,
) {
  if (!(await isForumBoardWithinPrivateTree(database, board.id))) return true;
  return canViewPrivateForumContent(database, board, userId);
}

export async function canViewPrivateForumContent(
  database: D1Database,
  board: ForumBoard,
  userId: string | null,
) {
  return (
    await authorizeDatabase(database, {
      userId,
      permission: "boards.view",
      boardId: board.id,
    })
  ).allowed;
}

export async function loadViewablePrivateBoardIds(
  database: D1Database,
  userId: string,
): Promise<Set<string>> {
  const result = await database
    .prepare(
      `SELECT DISTINCT path.descendant_id AS boardId
       FROM board_closure AS path
       WHERE EXISTS (
         SELECT 1 FROM group_members
         INNER JOIN group_permissions ON group_permissions.group_id = group_members.group_id
         WHERE group_members.user_id = ?
           AND group_permissions.permission_key = 'boards.view'
           AND (group_permissions.board_id IS NULL OR group_permissions.board_id = path.ancestor_id)
       )`,
    )
    .bind(userId)
    .all<{ boardId: string }>();
  return new Set(result.results.map((row) => row.boardId));
}

export async function canCreateForumThread(
  database: D1Database,
  board: ForumBoard,
  userId: string | null,
) {
  if (board.mode !== "posting") return false;
  return (
    await authorizeDatabase(database, {
      userId,
      permission: "threads.create",
      boardId: board.id,
    })
  ).allowed;
}

export async function canReplyInForumBoard(
  database: D1Database,
  board: ForumBoard,
  userId: string | null,
) {
  if (board.mode !== "posting") return false;
  return (
    await authorizeDatabase(database, {
      userId,
      permission: "posts.reply",
      boardId: board.id,
    })
  ).allowed;
}
