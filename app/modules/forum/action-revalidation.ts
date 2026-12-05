import { isLikeActionPath } from "./like-revalidation";

type RevalidationInput = {
  formAction?: string | null;
  defaultShouldRevalidate: boolean;
};

function pathnameOf(formAction: string | null | undefined) {
  if (!formAction) return null;
  let pathname: string;
  try {
    pathname = new URL(formAction, "https://cfbbs.invalid").pathname;
  } catch {
    pathname = formAction;
  }
  if (pathname.endsWith(".data")) pathname = pathname.slice(0, -5);
  return pathname;
}

/**
 * The thread page's default action creates a reply and returns the rendered
 * post, which the composer inserts in place. Re-running the thread loader (and
 * the root loader) would render the whole page a second time for no gain.
 * Child actions such as `/threads/:id/subscription` must keep revalidating, so
 * only the bare thread path is matched.
 */
export function isReplyActionPath(formAction: string | null | undefined) {
  const pathname = pathnameOf(formAction);
  return pathname !== null && /^\/threads\/[^/]+$/.test(pathname);
}

export function shouldRevalidateAfterForumAction(
  input: RevalidationInput,
): boolean {
  if (isLikeActionPath(input.formAction)) return false;
  if (isReplyActionPath(input.formAction)) return false;
  return input.defaultShouldRevalidate;
}
