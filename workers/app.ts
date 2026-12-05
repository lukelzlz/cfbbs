import { createRequestHandler } from "react-router";

import { applySecurityHeaders } from "@/modules/security/headers";
import {
  anonymousHtmlCacheKey,
  edgeHtmlCache,
  isEdgeCacheableHtml,
  withEdgeCacheHeaders,
} from "@/modules/security/html-edge-cache";

import { createWorkerFederation } from "@/modules/federation/server";
import { handlePublicActorCollectionActivity } from "@/modules/federation/collections";
import { handlePublicNoteActivity } from "@/modules/federation/object";
import { processFederationQueue } from "@/modules/jobs/federation-queue";
import { enqueuePendingOutboxEvents } from "@/modules/jobs/federation-outbox";
import { purgeExpiredRateLimits } from "@/modules/jobs/rate-limit-retention";
import { purgeExpiredRemoteObjects } from "@/modules/jobs/remote-retention";
import { scheduledWork } from "@/modules/jobs/scheduled";
import { processNotificationPushOutbox } from "@/modules/forum/notifications/push";
import { purgeExpiredRemoteActorQuarantines } from "@/modules/moderation/remote-quarantine";
import {
  createMediaStoreFromEnv,
  handleMediaHttp,
  purgeOrphanMedia,
} from "@/modules/media";

declare module "react-router" {
  export interface AppLoadContext {
    cloudflare: {
      env: Env;
      ctx: ExecutionContext;
    };
  }
}

const requestHandler = createRequestHandler(
  () => import("virtual:react-router/server-build"),
  import.meta.env.MODE,
);

// Cloudflare JavaScript Detections mutates HTML responses by appending a
// challenge script and hidden iframe. React Router hydrates the whole
// document, so that mutation makes the server and client trees diverge.
function preventCloudflareHtmlMutation(response: Response) {
  const contentType = response.headers.get("content-type")?.toLowerCase();
  if (!contentType?.startsWith("text/html")) return response;

  const headers = new Headers(response.headers);
  const cacheControl = headers.get("cache-control");
  if (!cacheControl) {
    headers.set("cache-control", "no-transform");
  } else if (!/\bno-transform\b/i.test(cacheControl)) {
    headers.set("cache-control", `${cacheControl}, no-transform`);
  }

  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  });
}

async function recordTestFederationFailure(env: Env, error: unknown) {
  if (env.FEDIFY_ALLOW_PRIVATE_ADDRESS !== "true") return;

  const exception = error instanceof Error ? error : new Error(String(error));
  await env.FEDIFY_KV.put(
    "cfbbs:test:last-federation-fetch-failure",
    JSON.stringify({
      at: new Date().toISOString(),
      name: exception.name,
      message: exception.message,
      stack: exception.stack?.slice(0, 8_000) ?? null,
    }),
    { expirationTtl: 600 },
  );
}

async function recordTestInboundRequest(env: Env, request: Request) {
  if (
    env.FEDIFY_ALLOW_PRIVATE_ADDRESS !== "true" ||
    !request.url.includes("/inbox")
  ) {
    return;
  }
  const metadata = {
    at: new Date().toISOString(),
    date: request.headers.get("date"),
    hasDigest: request.headers.has("digest"),
    hasSignature: request.headers.has("signature"),
    contentType: request.headers.get("content-type"),
  };
  // Awaiting this test-only write proves that the request reached the Worker;
  // the log lets Tail observe the same non-sensitive metadata if KV tracing
  // itself is unavailable.
  await env.FEDIFY_KV.put(
    "cfbbs:test:inbound-request-metadata",
    JSON.stringify(metadata),
    { expirationTtl: 600 },
  );
  console.log("CFBBS inbound ActivityPub request", metadata);
}

async function handleRequest(
  request: Request,
  env: Env,
  ctx: ExecutionContext,
): Promise<Response> {
  await recordTestInboundRequest(env, request);
  const mediaResponse = await handleMediaHttp(request, env);
  if (mediaResponse) return mediaResponse;

  const cacheKey = anonymousHtmlCacheKey(request);
  const cache = cacheKey ? edgeHtmlCache() : null;
  if (cacheKey && cache) {
    const cached = await cache.match(cacheKey);
    if (cached) return withEdgeCacheHeaders(cached, "hit");
  }

  const collectionResponse = await handlePublicActorCollectionActivity(
    request,
    env.DB,
    env.APP_ORIGIN,
  );
  if (collectionResponse) return collectionResponse;

  const noteResponse = await handlePublicNoteActivity(
    request,
    env.DB,
    env.APP_ORIGIN,
  );
  if (noteResponse) return noteResponse;

  const federation = await createWorkerFederation(env);
  try {
    const response = preventCloudflareHtmlMutation(
      await federation.fetch(request, {
        contextData: env,
        onNotFound: (unmatchedRequest) =>
          requestHandler(unmatchedRequest, {
            cloudflare: { env, ctx },
          }),
        onNotAcceptable: (unacceptableRequest) =>
          requestHandler(unacceptableRequest, {
            cloudflare: { env, ctx },
          }),
      }),
    );
    if (cacheKey && cache && isEdgeCacheableHtml(response)) {
      ctx.waitUntil(
        cache.put(cacheKey, withEdgeCacheHeaders(response.clone(), null)),
      );
      return withEdgeCacheHeaders(response, "miss");
    }
    return response;
  } catch (error) {
    ctx.waitUntil(recordTestFederationFailure(env, error));
    throw error;
  }
}

export default {
  async fetch(request, env, ctx) {
    return applySecurityHeaders(await handleRequest(request, env, ctx));
  },
  async queue(batch, env) {
    await processFederationQueue(batch, env);
  },
  scheduled(controller, env, ctx) {
    ctx.waitUntil(
      Promise.all(
        scheduledWork(
          controller.cron,
          () =>
            Promise.all([
              enqueuePendingOutboxEvents(env.DB, env.FEDERATION_QUEUE),
              processNotificationPushOutbox(
                env as Env & {
                  VAPID_PUBLIC_KEY?: string;
                  VAPID_PRIVATE_JWK?: string;
                  VAPID_SUBJECT?: string;
                },
              ),
            ]),
          [
            () => purgeExpiredRateLimits(env.DB),
            () => purgeExpiredRemoteObjects(env.DB),
            () => purgeExpiredRemoteActorQuarantines(env.DB),
            async () => {
              const store = createMediaStoreFromEnv(env);
              if (!store) return;
              const cutoff = new Date(
                Date.now() - 24 * 60 * 60 * 1_000,
              ).toISOString();
              await purgeOrphanMedia({
                database: env.DB,
                store,
                olderThanIso: cutoff,
              });
            },
          ],
        ),
      ),
    );
  },
} satisfies ExportedHandler<Env>;
