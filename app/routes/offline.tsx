export function meta() {
  return [{ title: "离线 · CFBBS" }];
}

export default function Offline() {
  return (
    <main className="mx-auto flex max-w-md flex-col items-center px-6 py-24 text-center">
      <span className="brand__mark" aria-hidden="true">
        C
      </span>
      <h1 className="mt-6 text-2xl font-semibold">离线了</h1>
      <p className="mt-3 text-sm text-slate-500">
        网络连接似乎断开了。恢复连接后重试即可继续浏览。
      </p>
      <button
        type="button"
        className="primary-button mt-6"
        onClick={() => window.location.reload()}
      >
        重试
      </button>
    </main>
  );
}
