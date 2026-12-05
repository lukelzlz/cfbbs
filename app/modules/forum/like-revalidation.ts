/**
 * A like only changes one post's counter. The action returns that counter, so
 * re-running every loader on the thread (and the root) after the POST is pure
 * duplicate work; the button updates from the fetcher result instead.
 */
export function isLikeActionPath(
  formAction: string | null | undefined,
): boolean {
  if (!formAction) return false;
  let pathname: string;
  try {
    pathname = new URL(formAction, "https://cfbbs.invalid").pathname;
  } catch {
    pathname = formAction;
  }
  if (pathname.endsWith(".data")) pathname = pathname.slice(0, -5);
  return /^\/posts\/[^/]+\/like$/.test(pathname);
}

export function shouldRevalidateAfterLike(input: {
  formAction?: string | null;
  defaultShouldRevalidate: boolean;
}): boolean {
  return isLikeActionPath(input.formAction)
    ? false
    : input.defaultShouldRevalidate;
}
