import { describe, expect, it, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// The component only needs Form's element/output; the router context is not
// part of what is being checked here.
vi.mock("react-router", async () => {
  const react = await import("react");
  return {
    Form: (props: React.ComponentProps<"form">) =>
      react.createElement(
        "form",
        { method: props.method, className: props.className },
        props.children,
      ),
  };
});

import { ConfirmPrompt, ConfirmSubmit } from "@/components/confirm-submit";

const deleteProps = {
  intent: "delete-account",
  trigger: "删除我的账户",
  confirmLabel: "确认删除账户",
  warning:
    "账户会被软删除并立即退出所有设备，此操作不可撤销。历史内容仍保留必要的联邦关联。",
  triggerClassName: "rounded-md border border-red-300 px-3 py-2 text-sm",
};

describe("ConfirmSubmit", () => {
  it("renders only an inert trigger before the first tap", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmSubmit, deleteProps),
    );

    expect(html).toContain("删除我的账户");
    expect(html).toContain('type="button"');
    expect(html).toContain('aria-expanded="false"');
    // Nothing that can submit: no form, no intent field, no confirm button.
    expect(html).not.toContain("<form");
    expect(html).not.toContain('name="intent"');
    expect(html).not.toContain("确认删除账户");
    expect(html).not.toContain("取消");
  });

  it("shows the consequence and an explicit confirm once armed", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmPrompt, {
        ...deleteProps,
        onCancel: () => {},
      }),
    );

    expect(html).toMatch(/<form[^>]*method="post"/);
    expect(html).toContain('name="intent"');
    expect(html).toContain('value="delete-account"');
    expect(html).toContain("此操作不可撤销");
    expect(html).toContain("确认删除账户");
    expect(html).toContain("取消");
    // The confirm control is the only submit button.
    expect(html.match(/type="submit"/g)).toHaveLength(1);
  });

  it("carries extra hidden fields for session-scoped actions", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmPrompt, {
        intent: "revoke-session",
        confirmLabel: "确认撤销",
        warning: "该设备会立即退出登录。",
        hiddenFields: { sessionId: "session-1" },
        onCancel: () => {},
      }),
    );

    expect(html).toContain('name="sessionId"');
    expect(html).toContain('value="session-1"');
  });
});
