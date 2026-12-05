import { useFetcher } from "react-router";

type LikeResponse = {
  ok: true;
  liked: boolean;
  likeCount: number;
};

/**
 * The like action returns the new counter instead of redirecting, so the
 * button can update in place and the thread route can skip revalidation.
 */
export function LikeButton({
  postId,
  liked,
  count,
}: {
  postId: string;
  liked: boolean;
  count: number;
}) {
  const fetcher = useFetcher<LikeResponse>();
  const current = fetcher.data;

  return (
    <fetcher.Form method="post" action={`/posts/${postId}/like`}>
      <button
        className="post-action"
        disabled={fetcher.state !== "idle"}
        aria-busy={fetcher.state !== "idle"}
      >
        {`${(current?.liked ?? liked) ? "取消点赞" : "点赞"}（${
          current?.likeCount ?? count
        }）`}
      </button>
    </fetcher.Form>
  );
}
