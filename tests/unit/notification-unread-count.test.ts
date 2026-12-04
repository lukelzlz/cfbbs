import { describe, expect, it } from "vitest";

import { countUnreadNotifications } from "@/modules/forum/notifications/read.server";

type Row = {
  id: string;
  boardId: string | null;
  boardVisibility: "public" | "private" | null;
  postVisibility: "public" | "private" | null;
  inPrivateTree: number;
  muted?: boolean;
};

function fakeDatabase(rows: Row[], viewableBoardIds: string[]) {
  const prepared: string[] = [];
  const database = {
    prepare(sql: string) {
      prepared.push(sql);
      return {
        bind() {
          return {
            all: async () => {
              if (sql.includes("SELECT DISTINCT path.descendant_id")) {
                return {
                  results: viewableBoardIds.map((boardId) => ({ boardId })),
                };
              }
              return {
                results: rows
                  .filter((row) => !row.muted)
                  .map((row) => ({
                    id: row.id,
                    boardId: row.boardId,
                    boardVisibility: row.boardVisibility,
                    postVisibility: row.postVisibility,
                    inPrivateTree: row.inPrivateTree,
                  })),
              };
            },
            first: async () => null,
            run: async () => ({ meta: { changes: 0 } }),
          };
        },
      };
    },
  } as unknown as D1Database;
  return { database, prepared };
}

const base = {
  boardVisibility: "public" as const,
  postVisibility: "public" as const,
  inPrivateTree: 0,
};

describe("countUnreadNotifications", () => {
  it("counts notifications in public boards", async () => {
    const { database, prepared } = fakeDatabase(
      [
        { ...base, id: "n1", boardId: "board-public" },
        { ...base, id: "n2", boardId: "board-public" },
      ],
      [],
    );
    await expect(countUnreadNotifications(database, "user-1")).resolves.toBe(2);
    expect(prepared).toHaveLength(2);
  });

  it("does not count notifications from an explicitly private board without a grant", async () => {
    const { database, prepared } = fakeDatabase(
      [
        {
          id: "n1",
          boardId: "board-private",
          boardVisibility: "private",
          postVisibility: "public",
          inPrivateTree: 1,
        },
        {
          id: "n2",
          boardId: "board-private",
          boardVisibility: "public",
          postVisibility: "private",
          inPrivateTree: 1,
        },
      ],
      [],
    );
    await expect(countUnreadNotifications(database, "user-1")).resolves.toBe(0);
    expect(prepared).toHaveLength(2);
  });

  it("counts a public board under a private ancestor when the user is granted the ancestor", async () => {
    const rows: Row[] = [
      {
        id: "n1",
        boardId: "board-child",
        boardVisibility: "public",
        postVisibility: "public",
        inPrivateTree: 1,
      },
    ];
    const granted = fakeDatabase(rows, ["board-child"]);
    await expect(
      countUnreadNotifications(granted.database, "user-1"),
    ).resolves.toBe(1);
    expect(granted.prepared).toHaveLength(2);

    const denied = fakeDatabase(rows, []);
    await expect(
      countUnreadNotifications(denied.database, "user-1"),
    ).resolves.toBe(0);
    expect(denied.prepared).toHaveLength(2);
  });

  it("counts site-level notifications without a board", async () => {
    const { database, prepared } = fakeDatabase(
      [
        {
          id: "n1",
          boardId: null,
          boardVisibility: null,
          postVisibility: null,
          inPrivateTree: 0,
        },
        {
          id: "n2",
          boardId: null,
          boardVisibility: null,
          postVisibility: "private",
          inPrivateTree: 0,
        },
      ],
      [],
    );
    await expect(countUnreadNotifications(database, "user-1")).resolves.toBe(1);
    expect(prepared).toHaveLength(2);
  });

  it("does not count notifications from a muted actor", async () => {
    const { database, prepared } = fakeDatabase(
      [
        { ...base, id: "n1", boardId: "board-public" },
        { ...base, id: "n2", boardId: "board-public", muted: true },
      ],
      [],
    );
    await expect(countUnreadNotifications(database, "user-1")).resolves.toBe(1);
    expect(prepared).toHaveLength(2);
    expect(prepared[0]).toContain("user_actor_preferences");
  });
});
