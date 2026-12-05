import { data, Form, redirect, useActionData } from "react-router";

import type { Route } from "./+types/settings.security";
import { ConfirmSubmit } from "@/components/confirm-submit";
import { authRequest, getSession } from "@/modules/identity/auth.server";
import {
  isValidDestructiveConfirmation,
  REVOKE_ALL_SESSIONS_CONFIRMATION,
} from "@/modules/identity/destructive-confirmation";
import {
  listUserSessions,
  revokeAllUserSessions,
  revokeUserSession,
  softDeleteUser,
} from "@/modules/identity/security.server";

async function securityData(request: Request, env: Env) {
  const session = await getSession(request, env);
  if (!session) throw redirect("/auth/login");
  const sessions = await listUserSessions(env.DB, session.user.id);
  return { session, sessions: sessions.results };
}

export async function loader({ request, context }: Route.LoaderArgs) {
  return securityData(request, context.cloudflare.env);
}

export async function action({ request, context }: Route.ActionArgs) {
  const current = await securityData(request, context.cloudflare.env);
  const form = await request.formData();
  const intent = String(form.get("intent") ?? "");
  const confirmation = String(form.get("confirmation") ?? "");
  if (intent === "revoke-session") {
    await revokeUserSession(
      context.cloudflare.env.DB,
      current.session.user.id,
      String(form.get("sessionId") ?? ""),
    );
    return redirect("/settings/security");
  }
  if (intent === "revoke-all") {
    if (
      !isValidDestructiveConfirmation({
        intent,
        confirmation,
        username: current.session.user.username ?? "",
      })
    ) {
      return data(
        { error: "确认文字不匹配，未退出任何设备。" },
        { status: 400 },
      );
    }
    await revokeAllUserSessions(
      context.cloudflare.env.DB,
      current.session.user.id,
    );
    return redirect("/auth/login");
  }
  if (intent === "change-password") {
    const response = await authRequest(
      request,
      context.cloudflare.env,
      "/api/auth/change-password",
      "POST",
      {
        currentPassword: String(form.get("currentPassword") ?? ""),
        newPassword: String(form.get("newPassword") ?? ""),
        revokeOtherSessions: true,
      },
    );
    if (!response.ok) {
      const payload = (await response.json().catch(() => null)) as {
        message?: string;
      } | null;
      return data(
        { error: payload?.message ?? "密码修改失败。" },
        { status: response.status },
      );
    }
    return redirect("/settings/security?changed=1");
  }
  if (intent === "delete-account") {
    if (
      !isValidDestructiveConfirmation({
        intent,
        confirmation,
        username: current.session.user.username ?? "",
      })
    ) {
      return data({ error: "用户名不匹配，账户未删除。" }, { status: 400 });
    }
    try {
      await softDeleteUser(context.cloudflare.env.DB, {
        actorUserId: current.session.user.id,
        userId: current.session.user.id,
        reason: "用户自行删除账户",
      });
    } catch (error) {
      return data(
        { error: error instanceof Error ? error.message : "无法删除账户。" },
        { status: 400 },
      );
    }
    return redirect("/auth/login?deleted=1");
  }
  return data({ error: "未知操作。" }, { status: 400 });
}

export default function SecuritySettings({ loaderData }: Route.ComponentProps) {
  const actionData = useActionData<typeof action>();
  return (
    <main className="mx-auto max-w-3xl px-6 py-12">
      <h1 className="text-3xl font-semibold tracking-tight">账户安全</h1>
      {actionData?.error ? (
        <p role="alert" className="text-destructive mt-4 text-sm">
          {actionData.error}
        </p>
      ) : null}
      <section className="mt-8 rounded-lg border p-5">
        <h2 className="text-lg font-semibold">修改密码</h2>
        <Form method="post" className="mt-4 grid gap-3 sm:grid-cols-3">
          <input type="hidden" name="intent" value="change-password" />
          <input
            required
            type="password"
            name="currentPassword"
            placeholder="当前密码"
            className="rounded-md border px-3 py-2"
          />
          <input
            required
            minLength={12}
            type="password"
            name="newPassword"
            placeholder="新密码（至少 12 位）"
            className="rounded-md border px-3 py-2"
          />
          <button className="bg-primary text-primary-foreground rounded-md px-3 py-2 text-sm font-medium">
            更新密码
          </button>
        </Form>
      </section>
      <section className="mt-8 rounded-lg border p-5">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="text-lg font-semibold">登录会话</h2>
          <ConfirmSubmit
            intent="revoke-all"
            trigger="撤销全部会话"
            confirmLabel="确认撤销全部会话"
            pendingLabel="正在退出所有设备…"
            warning="所有设备（包括当前设备）会立即退出登录，需要重新输入密码。"
            confirmation={{
              label: `输入「${REVOKE_ALL_SESSIONS_CONFIRMATION}」以确认`,
              expected: REVOKE_ALL_SESSIONS_CONFIRMATION,
              placeholder: REVOKE_ALL_SESSIONS_CONFIRMATION,
            }}
            triggerClassName="text-destructive text-sm hover:underline"
          />
        </div>
        <ul className="mt-4 space-y-3">
          {loaderData.sessions.map((session) => (
            <li
              key={session.id}
              className="bg-muted flex flex-wrap items-center justify-between gap-3 rounded-md px-3 py-3 text-sm"
            >
              <span>
                {session.userAgent ?? "未知设备"} ·{" "}
                {session.ipAddress ?? "未知 IP"}
                <br />
                <span className="text-muted-foreground text-xs">
                  创建于 {session.createdAt}
                </span>
              </span>
              <Form method="post">
                <input type="hidden" name="intent" value="revoke-session" />
                <input type="hidden" name="sessionId" value={session.id} />
                <button className="text-destructive hover:underline">
                  撤销
                </button>
              </Form>
            </li>
          ))}
        </ul>
      </section>
      <section className="border-destructive-border mt-8 rounded-lg border p-5">
        <h2 className="text-destructive text-lg font-semibold">删除账户</h2>
        <p className="text-muted-foreground mt-2 text-sm">
          账户会软删除并立即退出所有会话，历史内容仍保留必要的联邦关联。
        </p>
        <div className="mt-4">
          <ConfirmSubmit
            intent="delete-account"
            trigger="删除我的账户"
            confirmLabel="确认删除账户"
            pendingLabel="正在删除…"
            warning="账户会被软删除并立即退出所有设备，此操作不可撤销。历史内容仍保留必要的联邦关联。"
            confirmation={{
              label: `输入你的用户名 @${loaderData.session.user.username ?? ""} 以确认`,
              expected: loaderData.session.user.username ?? "",
              placeholder: loaderData.session.user.username ?? "",
            }}
            triggerClassName="border-destructive-border text-destructive hover:bg-destructive/10 rounded-md border px-4 py-2.5 text-sm"
          />
        </div>
      </section>
    </main>
  );
}
