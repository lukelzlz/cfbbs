import type { Route } from "./+types/api.markdown-preview";
import { renderMarkdownPreview } from "@/modules/forum/markdown/render";
import { requireVerifiedSession } from "@/modules/identity/auth.server";
import {
  consumeRateLimit,
  rateLimitResponse,
  rateLimitRules,
  requestIp,
} from "@/modules/rate-limit.server";

export async function action({ request, context }: Route.ActionArgs) {
  try {
    await requireVerifiedSession(request, context.cloudflare.env);
  } catch (error) {
    if (
      error instanceof Response &&
      (error.status === 401 || error.status === 403)
    ) {
      return Response.json(
        { ok: false, message: await error.text() },
        { status: error.status },
      );
    }
    throw error;
  }
  const limited = await consumeRateLimit(context.cloudflare.env.DB, {
    scope: "preview",
    subject: requestIp(request),
    rule: rateLimitRules.preview,
  });
  if (!limited.allowed) return rateLimitResponse(limited.retryAfter);
  const form = await request.formData();
  const preview = renderMarkdownPreview(form.get("markdown"));
  if (!preview.ok) {
    return Response.json(preview, { status: 400 });
  }
  return Response.json(preview);
}
