import { redirect } from "react-router";
import { eq } from "drizzle-orm";

import type { Route } from "./+types/users.$handle.follow";
import { createDatabase } from "@/db/client.server";
import { profiles } from "@/db/schema";
import { setLocalFollow } from "@/modules/identity/local-follows";
import { requireVerifiedSession } from "@/modules/identity/auth.server";
import { validateHandle } from "@/modules/identity/handle";
import {
  consumeWriteLimit,
  rateLimitRedirect,
  rateLimitRules,
} from "@/modules/rate-limit.server";

export async function action({ params, request, context }: Route.ActionArgs) {
  const session = await requireVerifiedSession(
    request,
    context.cloudflare.env,
  ).catch((error) => {
    if (error instanceof Response && error.status === 401) {
      throw redirect("/auth/login");
    }
    throw error;
  });
  const limited = await consumeWriteLimit(context.cloudflare.env.DB, {
    request,
    userId: session.user.id,
    scope: "interaction",
    rule: rateLimitRules.interaction,
  });
  if (!limited.allowed) return rateLimitRedirect(request, limited.retryAfter);
  const handle = validateHandle(params.handle ?? "");
  if (!handle.ok) throw new Response("Not found", { status: 404 });
  const profile = await createDatabase(
    context.cloudflare.env.DB,
  ).query.profiles.findFirst({
    where: eq(profiles.handle, handle.value),
  });
  if (!profile) throw new Response("Not found", { status: 404 });
  const form = await request.formData();
  const following = String(form.get("following") ?? "false") === "true";
  const result = await setLocalFollow(context.cloudflare.env.DB, {
    followerUserId: session.user.id,
    followingUserId: profile.userId,
    following,
  });
  if (!result.ok) return new Response(result.message, { status: 400 });
  return redirect(`/users/${handle.value}`);
}
