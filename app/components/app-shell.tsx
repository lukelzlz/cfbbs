import Bell from "lucide-react/dist/esm/icons/bell.mjs";
import Menu from "lucide-react/dist/esm/icons/menu.mjs";
import PenLine from "lucide-react/dist/esm/icons/pen-line.mjs";
import Search from "lucide-react/dist/esm/icons/search.mjs";
import { useEffect, useRef, useState } from "react";
import { Form, Link, useLocation, useMatches } from "react-router";
import {
  getMessage,
  type Locale,
  type Theme,
  messages,
} from "@/modules/i18n/messages";

type Session = {
  user: {
    username?: string | null;
    name?: string | null;
  };
} | null;

type PublishMatchData = {
  board?: { id?: unknown };
  boards?: Array<{ id?: unknown; mode?: unknown }>;
  canCreate?: unknown;
};

// 发帖没有独立路由，优先复用当前页板块或首页的 posting 板块。
function resolvePublishHref(matches: Array<{ data?: unknown }>): string {
  for (const match of [...matches].reverse()) {
    const data = match.data as PublishMatchData | null | undefined;
    if (!data || typeof data !== "object") continue;
    if (
      data.canCreate === true &&
      typeof data.board?.id === "string" &&
      data.board.id
    ) {
      return `/boards/${data.board.id}#create-thread`;
    }
    if (Array.isArray(data.boards)) {
      const target = data.boards.find(
        (board) => board?.mode === "posting" && typeof board.id === "string",
      );
      if (target && typeof target.id === "string") {
        return `/boards/${target.id}#create-thread`;
      }
    }
  }
  return "/";
}

export function AppShell({
  children,
  session,
  unreadNotifications = 0,
  initialLocale = "zh-CN",
  initialTheme = "system",
}: {
  children: React.ReactNode;
  session: Session;
  unreadNotifications?: number;
  initialLocale?: Locale;
  initialTheme?: Theme;
}) {
  const location = useLocation();
  const matches = useMatches();
  const publishHref = resolvePublishHref(matches);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const menuButtonRef = useRef<HTMLButtonElement>(null);
  const mobilePanelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!mobileOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setMobileOpen(false);
      menuButtonRef.current?.focus();
    };
    const closeOnOutsidePointer = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (mobilePanelRef.current?.contains(target)) return;
      if (menuButtonRef.current?.contains(target)) return;
      setMobileOpen(false);
    };
    document.addEventListener("keydown", closeOnEscape);
    document.addEventListener("pointerdown", closeOnOutsidePointer);
    return () => {
      document.removeEventListener("keydown", closeOnEscape);
      document.removeEventListener("pointerdown", closeOnOutsidePointer);
    };
  }, [mobileOpen]);
  useEffect(() => {
    localStorage.setItem("cfbbs.locale", locale);
    document.cookie = `cfbbs.locale=${encodeURIComponent(locale)}; Path=/; Max-Age=31536000; SameSite=Lax`;
    document.documentElement.lang = locale;
  }, [locale]);
  useEffect(() => {
    localStorage.setItem("cfbbs.theme", theme);
    document.cookie = `cfbbs.theme=${theme}; Path=/; Max-Age=31536000; SameSite=Lax`;
    document.documentElement.dataset.theme = theme;
  }, [theme]);
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    void navigator.serviceWorker.register("/sw.js").catch(() => undefined);
  }, []);
  const t = (key: keyof (typeof messages)["zh-CN"]) => getMessage(locale, key);
  const handle = session?.user.username ?? session?.user.name ?? "我的账号";
  const isActive = (href: string) =>
    href === "/"
      ? location.pathname === "/"
      : location.pathname.startsWith(href);

  return (
    <div className="app-shell">
      <a className="skip-link" href="#main-content">
        跳到主要内容
      </a>
      <header className="app-header">
        <div className="app-header__inner">
          <Link className="brand" to="/" aria-label="CFBBS 首页">
            <span className="brand__mark" aria-hidden="true">
              C
            </span>
            <span className="brand__name">CFBBS</span>
          </Link>

          <nav className="app-nav" aria-label="主导航">
            <Link
              className="app-nav__link"
              aria-current={isActive("/") ? "page" : undefined}
              to="/"
            >
              {t("home")}
            </Link>
            <Link
              className="app-nav__link"
              aria-current={isActive("/following") ? "page" : undefined}
              to="/following"
            >
              {t("following")}
            </Link>
            <Link
              className="app-nav__link"
              aria-current={isActive("/search") ? "page" : undefined}
              to="/search"
            >
              {t("search")}
            </Link>
          </nav>

          <div className="app-header__actions">
            <button
              ref={menuButtonRef}
              className="icon-button app-mobile-menu"
              type="button"
              aria-label={mobileOpen ? t("closeNav") : t("openNav")}
              aria-expanded={mobileOpen}
              aria-controls="app-mobile-panel"
              onClick={() => setMobileOpen((value) => !value)}
            >
              <Menu aria-hidden="true" />
            </button>
            <Link
              className="icon-button app-header__search"
              to="/search"
              aria-label="搜索"
            >
              <Search aria-hidden="true" />
            </Link>
            {session ? (
              <>
                <Link
                  className="icon-button app-notification"
                  to="/notifications"
                  aria-label={t("notifications")}
                >
                  <Bell aria-hidden="true" />
                  {unreadNotifications > 0 ? (
                    <span
                      className="notification-badge"
                      aria-label={`${unreadNotifications} 条未读通知`}
                    >
                      {unreadNotifications > 99 ? "99+" : unreadNotifications}
                    </span>
                  ) : null}
                </Link>
                <Link className="user-menu" to={`/users/${handle}`}>
                  <span className="avatar avatar--small" aria-hidden="true">
                    {handle.slice(0, 1).toUpperCase()}
                  </span>
                  <span className="user-menu__name">{handle}</span>
                </Link>
                <Link className="text-button" to="/settings/security">
                  {t("security")}
                </Link>
                <Link className="text-button" to="/settings/notifications">
                  {t("notifications")}
                </Link>
                <Form method="post" action="/auth/logout">
                  <button className="text-button" type="submit">
                    {t("signOut")}
                  </button>
                </Form>
                <Link
                  className="primary-button primary-button--small app-header__compose"
                  to={publishHref}
                >
                  <PenLine aria-hidden="true" />
                  {t("compose")}
                </Link>
              </>
            ) : (
              <>
                <Link className="text-button app-sign-in" to="/auth/login">
                  {t("signIn")}
                </Link>
                <Link
                  className="primary-button primary-button--small"
                  to="/auth/register"
                >
                  <PenLine aria-hidden="true" />
                  注册
                </Link>
              </>
            )}
            <label className="preference-select">
              <span className="sr-only">{t("language")}</span>
              <select
                aria-label={t("language")}
                value={locale}
                onChange={(event) =>
                  setLocale(event.currentTarget.value as Locale)
                }
              >
                <option value="zh-CN">中</option>
                <option value="en-US">EN</option>
              </select>
            </label>
            <label className="preference-select">
              <span className="sr-only">{t("theme")}</span>
              <select
                aria-label={t("theme")}
                value={theme}
                onChange={(event) =>
                  setTheme(event.currentTarget.value as Theme)
                }
              >
                <option value="system">{t("system")}</option>
                <option value="light">{t("light")}</option>
                <option value="dark">{t("dark")}</option>
              </select>
            </label>
          </div>
        </div>
      </header>
      {mobileOpen ? (
        <div
          className="app-mobile-panel"
          id="app-mobile-panel"
          ref={mobilePanelRef}
        >
          <nav className="app-mobile-panel__nav" aria-label="移动端导航">
            <Link
              aria-current={isActive("/") ? "page" : undefined}
              onClick={() => setMobileOpen(false)}
              to="/"
            >
              {t("home")}
            </Link>
            <Link
              aria-current={isActive("/following") ? "page" : undefined}
              onClick={() => setMobileOpen(false)}
              to="/following"
            >
              {t("following")}
            </Link>
            <Link
              aria-current={isActive("/search") ? "page" : undefined}
              onClick={() => setMobileOpen(false)}
              to="/search"
            >
              {t("search")}
            </Link>
            <Link onClick={() => setMobileOpen(false)} to="/notifications">
              {t("notifications")}
            </Link>
            {session ? (
              <>
                <Link
                  onClick={() => setMobileOpen(false)}
                  to={`/users/${handle}`}
                >
                  {t("myProfile")}
                </Link>
                <Link
                  onClick={() => setMobileOpen(false)}
                  to="/settings/security"
                >
                  {t("security")}
                </Link>
                <Form method="post" action="/auth/logout">
                  <button type="submit">{t("signOut")}</button>
                </Form>
              </>
            ) : null}
          </nav>
          <div
            className="app-mobile-panel__section"
            role="group"
            aria-label={t("language")}
          >
            <p className="app-mobile-panel__heading">{t("language")}</p>
            <button
              type="button"
              aria-pressed={locale === "zh-CN"}
              onClick={() => setLocale("zh-CN")}
            >
              <span>中文</span>
              <span className="app-mobile-panel__check" aria-hidden="true">
                {locale === "zh-CN" ? "✓" : ""}
              </span>
            </button>
            <button
              type="button"
              aria-pressed={locale === "en-US"}
              onClick={() => setLocale("en-US")}
            >
              <span>English</span>
              <span className="app-mobile-panel__check" aria-hidden="true">
                {locale === "en-US" ? "✓" : ""}
              </span>
            </button>
          </div>
          <div
            className="app-mobile-panel__section"
            role="group"
            aria-label={t("theme")}
          >
            <p className="app-mobile-panel__heading">{t("theme")}</p>
            {(
              [
                ["system", t("system")],
                ["light", t("light")],
                ["dark", t("dark")],
              ] as Array<[Theme, string]>
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={theme === value}
                onClick={() => setTheme(value)}
              >
                <span>{label}</span>
                <span className="app-mobile-panel__check" aria-hidden="true">
                  {theme === value ? "✓" : ""}
                </span>
              </button>
            ))}
          </div>
        </div>
      ) : null}
      <div className="app-shell__body">{children}</div>
    </div>
  );
}
