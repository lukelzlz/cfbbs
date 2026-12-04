export function meta() {
  return [{ title: "离线 · CFBBS" }];
}

// This page is precached as the offline shell, so it must not depend on any
// external stylesheet or font: on a cold offline start /assets/*.css may not be
// in the cache at all. Everything here is inlined, light/dark via media query.
const shellCss = `
.offline-shell {
  --offline-bg: #f4f5f7;
  --offline-fg: #1f2933;
  --offline-muted: #6b7480;
  --offline-primary: #e56b42;
  /* Fixed overlay so the (possibly unstyled) app shell behind it is fully
     covered on a cold offline start. */
  position: fixed;
  inset: 0;
  z-index: 100;
  overflow: auto;
  display: grid;
  place-items: center;
  padding: 24px;
  background: var(--offline-bg);
  color: var(--offline-fg);
  font-family: "Geist Variable", ui-sans-serif, system-ui, "PingFang SC",
    "Hiragino Sans GB", "Microsoft YaHei", "Noto Sans SC", sans-serif;
  text-align: center;
}
.offline-shell main { max-width: 26rem; }
.offline-shell .mark {
  display: grid;
  width: 44px;
  height: 44px;
  margin: 0 auto;
  place-items: center;
  border-radius: 12px;
  background: var(--offline-primary);
  color: #fff;
  font-size: 22px;
  font-weight: 800;
  box-shadow: 0 5px 12px rgb(229 107 66 / 20%);
}
.offline-shell h1 { margin: 24px 0 0; font-size: 24px; font-weight: 600; }
.offline-shell p { margin: 12px 0 0; font-size: 14px; line-height: 1.6; color: var(--offline-muted); }
.offline-shell button {
  min-height: 42px;
  margin-top: 24px;
  border: 1px solid var(--offline-primary);
  border-radius: 8px;
  background: var(--offline-primary);
  color: #fff;
  padding: 0 18px;
  font: inherit;
  font-size: 14px;
  font-weight: 650;
  cursor: pointer;
}
.offline-shell button:hover { background: #d85d36; border-color: #d85d36; }
@media (prefers-color-scheme: dark) {
  .offline-shell {
    --offline-bg: #151515;
    --offline-fg: #f5f2ed;
    --offline-muted: #aaa49c;
  }
}
`;

export default function Offline() {
  return (
    <div className="offline-shell">
      <style>{shellCss}</style>
      <main>
        <span className="mark" aria-hidden="true">
          C
        </span>
        <h1>离线了</h1>
        <p>网络连接似乎断开了。恢复连接后重试即可继续浏览。</p>
        <button type="button" onClick={() => window.location.reload()}>
          重试
        </button>
      </main>
    </div>
  );
}
