import {
  isRouteErrorResponse,
  Links,
  Meta,
  Outlet,
  Scripts,
  ScrollRestoration,
} from "react-router";

import type { Route } from "./+types/root";
import "./app.css";
import { AppShell } from "./components/app-shell";
import { getSession } from "./modules/identity/auth.server";
import { countUnreadNotifications } from "./modules/forum/notifications/read.server";
import { shouldRevalidateAfterForumAction } from "./modules/forum/action-revalidation";
import {
  localeFromAcceptLanguage,
  type Locale,
  type Theme,
} from "./modules/i18n/messages";

export const links: Route.LinksFunction = () => [
  { rel: "manifest", href: "/manifest.webmanifest" },
  { rel: "apple-touch-icon", href: "/icons/apple-touch-icon.png" },
];

export async function loader({ request, context }: Route.LoaderArgs) {
  let session = null;
  try {
    session = await getSession(request, context.cloudflare.env);
  } catch (error) {
    // Public pages should still render in a fresh local dev environment before
    // the optional auth secret has been added.
    if (
      !(error instanceof Error) ||
      !error.message.includes("BETTER_AUTH_SECRET")
    ) {
      throw error;
    }
  }
  const unreadNotifications = session
    ? await countUnreadNotifications(context.cloudflare.env.DB, session.user.id)
    : 0;
  const cookie = request.headers.get("Cookie") ?? "";
  const localeCookie = cookie.match(/(?:^|;\s*)cfbbs\.locale=([^;]+)/)?.[1];
  const themeCookie = cookie.match(/(?:^|;\s*)cfbbs\.theme=([^;]+)/)?.[1];
  const locale: Locale =
    localeCookie === "en-US" || localeCookie === "zh-CN"
      ? localeCookie
      : localeFromAcceptLanguage(request.headers.get("Accept-Language"));
  const theme: Theme =
    themeCookie === "light" ||
    themeCookie === "dark" ||
    themeCookie === "system"
      ? themeCookie
      : "system";
  return { session, unreadNotifications, locale, theme };
}

export function shouldRevalidate(
  args: Parameters<typeof shouldRevalidateAfterForumAction>[0],
) {
  return shouldRevalidateAfterForumAction(args);
}

export function Layout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" suppressHydrationWarning>
      <head>
        <meta charSet="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        {/* Written directly in <head>: route meta replaces (not merges) the
            parent's meta, so a root meta export loses theme-color on / and
            /offline. */}
        <meta name="theme-color" content="#e56b42" />
        {/* Apply the stored theme before hydration, otherwise dark users get a
            white flash on every full page load. Only the fixed `cfbbs.theme`
            cookie is read and the value must be light|dark|system, so nothing
            attacker-controlled is written to the DOM. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var t="system",c=document.cookie.split(";");for(var i=0;i<c.length;i++){var p=c[i].trim();if(p.indexOf("cfbbs.theme=")===0){var v=p.slice(12);if(v==="light"||v==="dark")t=v;}}document.documentElement.dataset.theme=t;}catch(e){document.documentElement.dataset.theme="system";}})();`,
          }}
        />
        <Meta />
        <Links />
      </head>
      <body>
        {children}
        <ScrollRestoration />
        <Scripts />
      </body>
    </html>
  );
}

export default function App({ loaderData }: Route.ComponentProps) {
  return (
    <AppShell
      session={loaderData.session}
      unreadNotifications={loaderData.unreadNotifications}
      initialLocale={loaderData.locale}
      initialTheme={loaderData.theme}
    >
      <Outlet />
    </AppShell>
  );
}

export function ErrorBoundary({ error }: Route.ErrorBoundaryProps) {
  let message = "出错了";
  let details = "发生了意外错误。";
  let stack: string | undefined;

  if (isRouteErrorResponse(error)) {
    message = error.status === 404 ? "404" : "出错了";
    details =
      error.status === 404
        ? "请求的页面不存在。"
        : typeof error.data === "string" && error.data.trim()
          ? error.data
          : error.statusText || details;
  } else if (import.meta.env.DEV && error && error instanceof Error) {
    details = error.message;
    stack = error.stack;
  }

  return (
    <main className="container mx-auto p-4 pt-16">
      <h1>{message}</h1>
      <p>{details}</p>
      {stack && (
        <pre className="w-full overflow-x-auto p-4">
          <code>{stack}</code>
        </pre>
      )}
    </main>
  );
}
