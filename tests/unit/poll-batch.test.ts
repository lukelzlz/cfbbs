import { describe, expect, it, vi } from "vitest";
import {
  listReactionSummaries,
  loadPollViews,
  loadQuoteUris,
} from "@/modules/forum/p2";

type Row = Record<string, unknown>;

function fakeDatabase(handler: (sql: string, params: unknown[]) => Row[]) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const database = {
    prepare(sql: string) {
      let params: unknown[] = [];
      const statement = {
        bind(...values: unknown[]) {
          params = values;
          return statement;
        },
        async all() {
          calls.push({ sql, params });
          return { results: handler(sql, params) };
        },
        async first() {
          calls.push({ sql, params });
          return handler(sql, params)[0] ?? null;
        },
        async run() {
          calls.push({ sql, params });
          return { meta: { changes: 1 } };
        },
      };
      return statement;
    },
  } as unknown as D1Database;
  return { database, calls };
}

describe("batch poll views", () => {
  it("returns an empty map without touching the database for no posts", async () => {
    const handler = vi.fn((): Row[] => []);
    const { database, calls } = fakeDatabase(handler);
    const views = await loadPollViews(database, [], "user-1");
    expect(views.size).toBe(0);
    expect(calls).toHaveLength(0);
    expect(handler).not.toHaveBeenCalled();
  });

  it("groups options by post and marks the viewer's vote", async () => {
    const { database, calls } = fakeDatabase((sql) => {
      if (sql.includes("FROM polls")) {
        return [
          { postId: "post-1", multiple: 1, closesAt: null },
          { postId: "post-2", multiple: 0, closesAt: "2027-01-01T00:00:00.000Z" },
        ];
      }
      if (sql.includes("FROM poll_options")) {
        return [
          { postId: "post-1", id: "o1", label: "A", position: 0, votes: 3 },
          { postId: "post-1", id: "o2", label: "B", position: 1, votes: 1 },
          { postId: "post-2", id: "o3", label: "C", position: 0, votes: 0 },
        ];
      }
      if (sql.includes("FROM poll_votes")) {
        return [{ postId: "post-1" }];
      }
      return [];
    });

    const views = await loadPollViews(
      database,
      ["post-1", "post-2", "post-3"],
      "user-1",
    );

    expect(views.size).toBe(2);
    expect(views.get("post-1")).toMatchObject({
      postId: "post-1",
      multiple: true,
      hasVoted: true,
    });
    expect(views.get("post-1")?.options).toEqual([
      { id: "o1", label: "A", position: 0, votes: 3 },
      { id: "o2", label: "B", position: 1, votes: 1 },
    ]);
    expect(views.get("post-2")).toMatchObject({
      multiple: false,
      hasVoted: false,
    });
    expect(views.get("post-3")).toBeUndefined();

    // polls, options, votes: three queries total regardless of post count.
    expect(calls).toHaveLength(3);
    expect(calls[2].params).toEqual(["post-1", "post-2", "user-1"]);
  });

  it("skips the vote query for anonymous viewers", async () => {
    const { database, calls } = fakeDatabase((sql) => {
      if (sql.includes("FROM polls")) {
        return [{ postId: "post-1", multiple: 0, closesAt: null }];
      }
      if (sql.includes("FROM poll_options")) {
        return [{ postId: "post-1", id: "o1", label: "A", position: 0, votes: 2 }];
      }
      return [];
    });
    const views = await loadPollViews(database, ["post-1"], null);
    expect(views.get("post-1")?.hasVoted).toBe(false);
    expect(calls).toHaveLength(2);
  });
});

describe("batch reaction summaries", () => {
  it("groups reactions per post and keeps count order", async () => {
    const { database, calls } = fakeDatabase((sql) => {
      if (sql.includes("FROM post_reactions")) {
        return [
          {
            postId: "post-1",
            emoji: "👍",
            customEmojiUrl: null,
            count: 4,
            viewerCount: 1,
          },
          {
            postId: "post-1",
            emoji: "🔥",
            customEmojiUrl: null,
            count: 1,
            viewerCount: 0,
          },
          {
            postId: "post-2",
            emoji: "👍",
            customEmojiUrl: "https://cdn.example/emoji.png",
            count: 2,
            viewerCount: 0,
          },
        ];
      }
      return [];
    });

    const summaries = await listReactionSummaries(
      database,
      ["post-1", "post-2"],
      "user-1",
    );

    expect(summaries.get("post-1")).toEqual([
      {
        emoji: "👍",
        count: 4,
        viewerReacted: true,
        customEmojiUrl: null,
      },
      {
        emoji: "🔥",
        count: 1,
        viewerReacted: false,
        customEmojiUrl: null,
      },
    ]);
    expect(summaries.get("post-2")).toEqual([
      {
        emoji: "👍",
        count: 2,
        viewerReacted: false,
        customEmojiUrl: "https://cdn.example/emoji.png",
      },
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].params).toEqual(["user-1", "post-1", "post-2"]);
  });

  it("returns an empty map for no posts", async () => {
    const { database, calls } = fakeDatabase(() => []);
    expect((await listReactionSummaries(database, [], null)).size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});

describe("batch quote uris", () => {
  it("keeps the earliest quote per post in a deterministic order", async () => {
    const { database, calls } = fakeDatabase((sql) => {
      if (sql.includes("FROM post_quotes")) {
        return [
          { postId: "post-1", targetUri: "https://remote.example/first" },
          { postId: "post-1", targetUri: "https://remote.example/second" },
          { postId: "post-2", targetUri: "https://remote.example/third" },
        ];
      }
      return [];
    });

    const quotes = await loadQuoteUris(database, ["post-1", "post-2"]);
    expect(quotes.get("post-1")).toBe("https://remote.example/first");
    expect(quotes.get("post-2")).toBe("https://remote.example/third");
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toContain(
      "ORDER BY post_id ASC, created_at ASC, id ASC",
    );
  });

  it("returns an empty map without querying for no posts", async () => {
    const { database, calls } = fakeDatabase(() => []);
    expect((await loadQuoteUris(database, [])).size).toBe(0);
    expect(calls).toHaveLength(0);
  });
});
