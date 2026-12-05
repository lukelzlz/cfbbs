import SearchIcon from "lucide-react/dist/esm/icons/search.mjs";
import { Form, Link, data, redirect, useActionData } from "react-router";

import type { Route } from "./+types/search";
import {
  createOutboundFollow,
  undoOutboundFollow,
} from "@/modules/federation/follows";
import {
  lookupRemoteResource,
  parseRemoteLookupTarget,
  resolveRemoteActorForFollow,
  type ResolvedRemoteActor,
} from "@/modules/federation/remote-lookup";
import {
  decodeSearchCursor,
  searchLocalPostsPage,
} from "@/modules/forum/search/service";
import {
  getSession,
  requireVerifiedSession,
} from "@/modules/identity/auth.server";
import {
  consumeRateLimit,
  rateLimitResponse,
  rateLimitRules,
  requestIp,
} from "@/modules/rate-limit.server";

type ActiveOutboundFollow = {
  followActivityId: string;
};

async function loadActiveOutboundFollow(
  database: D1Database,
  localActorId: string,
  remoteActorUri: string,
) {
  return database
    .prepare(
      "SELECT follow_activity_id AS followActivityId FROM federation_follows WHERE follower_actor_id = ? AND following_actor_id = ? AND state IN ('pending', 'accepted') LIMIT 1",
    )
    .bind(localActorId, remoteActorUri)
    .first<ActiveOutboundFollow>();
}

export async function loader({ request, context }: Route.LoaderArgs) {
  const limited = await consumeRateLimit(context.cloudflare.env.DB, {
    scope: "search",
    subject: requestIp(request),
    rule: rateLimitRules.search,
  });
  if (!limited.allowed) throw rateLimitResponse(limited.retryAfter);
  const query = new URL(request.url).searchParams.get("q") ?? "";
  const cursorValue = new URL(request.url).searchParams.get("cursor");
  const cursor = decodeSearchCursor(cursorValue);
  if (cursorValue !== null && !cursor)
    throw new Response("Invalid cursor", { status: 400 });
  let session: Awaited<ReturnType<typeof getSession>>;
  try {
    session = await getSession(request, context.cloudflare.env);
  } catch {
    return {
      query,
      results: [],
      nextCursor: null,
      remoteLookup: null,
      remoteLookupError: null,
      searchError: "暂时无法读取登录状态，请稍后重试。",
      session: null,
      followingRemote: false,
    };
  }
  const remoteTarget = parseRemoteLookupTarget(query);
  if (remoteTarget) {
    try {
      const remoteLookup = await lookupRemoteResource(remoteTarget);
      let followingRemote = false;
      if (session && remoteLookup.kind === "actor") {
        const active = await loadActiveOutboundFollow(
          context.cloudflare.env.DB,
          session.user.id,
          remoteLookup.url,
        );
        followingRemote = active !== null;
      }
      return {
        query,
        results: [],
        nextCursor: null,
        remoteLookup,
        remoteLookupError: null,
        searchError: null,
        session,
        followingRemote,
      };
    } catch {
      return {
        query,
        results: [],
        nextCursor: null,
        remoteLookup: null,
        remoteLookupError: "无法获取这个远端 ActivityPub 资源。",
        searchError: null,
        session,
        followingRemote: false,
      };
    }
  }
  let page;
  try {
    page = await searchLocalPostsPage(context.cloudflare.env.DB, query, cursor);
  } catch (error) {
    console.error("Local search failed", {
      error: error instanceof Error ? error.name : "unknown",
    });
    return {
      query,
      results: [],
      nextCursor: null,
      remoteLookup: null,
      remoteLookupError: null,
      searchError: "搜索服务暂时不可用，请稍后重试。",
      session,
      followingRemote: false,
    };
  }
  return {
    query,
    results: page.results,
    nextCursor: page.nextCursor,
    remoteLookup: null,
    remoteLookupError: null,
    searchError: null,
    session,
    followingRemote: false,
  };
}

async function requireRemoteActor(
  query: string,
): Promise<
  | { ok: true; following: ResolvedRemoteActor; query: string }
  | { ok: false; error: string }
> {
  const remoteTarget = parseRemoteLookupTarget(query);
  if (!remoteTarget) {
    return { ok: false, error: "请提供完整的远端 handle 或 HTTPS Actor URL。" };
  }
  const following = await resolveRemoteActorForFollow(remoteTarget);
  return { ok: true, following, query };
}

export async function action({ request, context }: Route.ActionArgs) {
  const session = await requireVerifiedSession(
    request,
    context.cloudflare.env,
  ).catch((error) => {
    if (error instanceof Response && error.status === 401) {
      throw redirect("/auth/login");
    }
    throw error;
  });

  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const query = String(form.get("q") ?? "");
  if (intent !== "follow-remote" && intent !== "unfollow-remote") {
    return data({ error: "未知操作。" }, { status: 400 });
  }

  const username =
    typeof session.user.username === "string" ? session.user.username : null;
  if (!username) {
    return data({ error: "当前登录账号缺少用户名。" }, { status: 400 });
  }

  try {
    const resolved = await requireRemoteActor(query);
    if (!resolved.ok) return data({ error: resolved.error }, { status: 400 });
    const { following } = resolved;

    if (intent === "follow-remote") {
      await createOutboundFollow(context.cloudflare.env.DB, {
        eventId: crypto.randomUUID(),
        localActorId: session.user.id,
        localHandle: username,
        origin: context.cloudflare.env.APP_ORIGIN,
        following,
      });
    } else {
      const active = await loadActiveOutboundFollow(
        context.cloudflare.env.DB,
        session.user.id,
        following.uri,
      );
      if (!active) {
        return data({ error: "当前没有可取消的远端关注。" }, { status: 400 });
      }
      const undone = await undoOutboundFollow(context.cloudflare.env.DB, {
        eventId: crypto.randomUUID(),
        localActorId: session.user.id,
        localHandle: username,
        origin: context.cloudflare.env.APP_ORIGIN,
        following,
        followActivityId: active.followActivityId,
      });
      if (!undone) {
        return data({ error: "取消关注失败。" }, { status: 400 });
      }
    }
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message
        : intent === "unfollow-remote"
          ? "取消关注远端账号失败。"
          : "关注远端账号失败。";
    return data({ error: message }, { status: 400 });
  }

  return redirect(`/search?q=${encodeURIComponent(query)}`);
}

export default function SearchPage({ loaderData }: Route.ComponentProps) {
  const actionData = useActionData<typeof action>();
  const searched = loaderData.query.trim().length > 0;
  const canFollowRemote =
    loaderData.session !== null &&
    loaderData.session.user.emailVerified &&
    loaderData.remoteLookup?.kind === "actor";
  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <div className="flex items-baseline justify-between gap-4">
        <div>
          <p className="text-sm text-muted-foreground">
            检索公开的本地内容，或查询完整的远端 handle / HTTPS URL
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-tight">搜索</h1>
        </div>
        <Link className="text-sm text-link hover:underline" to="/">
          返回论坛
        </Link>
      </div>
      <Form method="get" className="mt-8 flex gap-3">
        <label className="sr-only" htmlFor="search-query">
          搜索关键词
        </label>
        <input
          id="search-query"
          name="q"
          defaultValue={loaderData.query}
          maxLength={200}
          placeholder="搜索主题或回复"
          className="min-w-0 flex-1 rounded-md border px-3 py-2"
        />
        <button className="inline-flex items-center gap-2 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:bg-primary/90">
          <SearchIcon className="size-4" />
          搜索
        </button>
      </Form>
      {actionData?.error ? (
        <p role="alert" className="mt-4 text-sm text-destructive">
          {actionData.error}
        </p>
      ) : null}
      {loaderData.remoteLookup ? (
        <section className="mt-8 rounded-lg border p-5" aria-live="polite">
          <p className="text-sm text-muted-foreground">远端 ActivityPub 资源</p>
          <h2 className="mt-1 text-lg font-semibold">
            {loaderData.remoteLookup.name}
          </h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {loaderData.remoteLookup.kind === "actor" ? "账号" : "对象"} ·{" "}
            {loaderData.remoteLookup.type}
          </p>
          <a
            className="mt-3 inline-block text-sm text-link hover:underline"
            href={loaderData.remoteLookup.url}
          >
            {loaderData.remoteLookup.url}
          </a>
          {canFollowRemote ? (
            <Form method="post" className="mt-4">
              <input type="hidden" name="q" value={loaderData.query} />
              <input
                type="hidden"
                name="intent"
                value={
                  loaderData.followingRemote
                    ? "unfollow-remote"
                    : "follow-remote"
                }
              />
              <button className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted">
                {loaderData.followingRemote ? "取消关注" : "关注这个远端账号"}
              </button>
            </Form>
          ) : null}
        </section>
      ) : null}
      {loaderData.remoteLookupError ? (
        <p role="alert" className="mt-8 text-sm text-destructive">
          {loaderData.remoteLookupError}
        </p>
      ) : null}
      {loaderData.searchError ? (
        <p
          role="alert"
          className="mt-8 rounded-md border border-destructive-border bg-destructive-soft p-4 text-sm text-destructive-soft-foreground"
        >
          {loaderData.searchError}
        </p>
      ) : null}
      {loaderData.results.length > 0 ? (
        <section className="mt-8">
          <h2 className="text-sm font-medium text-muted-foreground">本地结果</h2>
          <ol className="mt-4 space-y-4">
            {loaderData.results.map((result) => (
              <li key={result.postId} className="rounded-lg border p-4">
                <Link
                  className="font-medium text-link hover:underline"
                  to={`/threads/${result.threadId}#post-${result.postId}`}
                >
                  {result.title}
                </Link>
                <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">
                  {result.excerpt}
                </p>
                <time
                  className="mt-2 block text-xs text-muted-foreground"
                  dateTime={result.publishedAt}
                >
                  {result.publishedAt.slice(0, 16).replace("T", " ")}
                </time>
              </li>
            ))}
          </ol>
        </section>
      ) : !loaderData.searchError &&
        searched &&
        !loaderData.remoteLookup &&
        !loaderData.remoteLookupError ? (
        <p className="mt-8 text-sm text-muted-foreground">没有找到匹配的本地内容。</p>
      ) : !searched ? (
        <p className="mt-8 text-sm text-muted-foreground">
          输入关键词以查找公开的本地讨论。
        </p>
      ) : null}
      {loaderData.nextCursor ? (
        <Link
          className="mt-5 inline-block text-sm text-link hover:underline"
          to={`/search?q=${encodeURIComponent(loaderData.query)}&cursor=${loaderData.nextCursor}`}
        >
          加载更多搜索结果
        </Link>
      ) : null}
    </main>
  );
}
