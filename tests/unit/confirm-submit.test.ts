import { afterEach, describe, expect, it, vi } from "vitest";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const navigation = vi.hoisted(() => ({ state: "idle" as string }));

// The component only needs Form's element/output and the navigation state; the
// router context is not part of what is being checked here.
vi.mock("react-router", async () => {
  const react = await import("react");
  return {
    Form: (props: React.ComponentProps<"form">) =>
      react.createElement(
        "form",
        { id: props.id, method: props.method, className: props.className },
        props.children,
      ),
    useNavigation: () => ({ state: navigation.state }),
  };
});

import {
  ConfirmPrompt,
  ConfirmSubmit,
  isConfirmationSatisfied,
} from "@/components/confirm-submit";

const deleteProps = {
  intent: "delete-account",
  trigger: "删除我的账户",
  confirmLabel: "确认删除账户",
  pendingLabel: "正在删除…",
  warning:
    "账户会被软删除并立即退出所有设备，此操作不可撤销。历史内容仍保留必要的联邦关联。",
  triggerClassName: "rounded-md border border-red-300 px-3 py-2 text-sm",
};

afterEach(() => {
  navigation.state = "idle";
});

describe("ConfirmSubmit", () => {
  it("renders only an inert trigger before the first step", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmSubmit, deleteProps),
    );

    expect(html).toContain("删除我的账户");
    expect(html).toContain('type="button"');
    // The trigger advertises the collapsed state and no panel to control yet.
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("aria-controls");
    // Nothing that can submit: no form, no intent field, no confirm button.
    expect(html).not.toContain("<form");
    expect(html).not.toContain('name="intent"');
    expect(html).not.toContain("确认删除账户");
    expect(html).not.toContain("取消");
  });

  it("announces the consequence and offers an explicit confirm", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmPrompt, {
        ...deleteProps,
        id: "confirm-panel",
        onCancel: () => {},
      }),
    );

    expect(html).toMatch(/<form[^>]*id="confirm-panel"[^>]*method="post"/);
    expect(html).toContain('name="intent"');
    expect(html).toContain('value="delete-account"');
    // The warning is a live region, so a screen reader reads it on insert.
    expect(html).toMatch(/<p[^>]*role="alert"/);
    expect(html).toContain("此操作不可撤销");
    expect(html).toContain("确认删除账户");
    expect(html).toContain("取消");
    // The confirm control is the only submit button.
    expect(html.match(/type="submit"/g)).toHaveLength(1);
    expect(html).not.toContain('disabled=""');
  });

  it("locks both panel buttons while the form is submitting", () => {
    navigation.state = "submitting";
    const html = renderToStaticMarkup(
      React.createElement(ConfirmPrompt, {
        ...deleteProps,
        id: "confirm-panel",
        onCancel: () => {},
      }),
    );

    expect(html).toContain("正在删除…");
    expect(html).not.toContain(">确认删除账户<");
    expect(html.match(/disabled=""/g)).toHaveLength(2);
  });

  it("disables the trigger while any submission is in flight", () => {
    navigation.state = "submitting";
    const html = renderToStaticMarkup(
      React.createElement(ConfirmSubmit, deleteProps),
    );

    expect(html).toContain("删除我的账户");
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain("<form");
  });

  it("carries extra hidden fields for session-scoped actions", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmPrompt, {
        intent: "revoke-session",
        confirmLabel: "确认撤销",
        pendingLabel: "正在撤销…",
        warning: "该设备会立即退出登录。",
        hiddenFields: { sessionId: "session-1" },
        id: "confirm-panel",
        onCancel: () => {},
      }),
    );

    expect(html).toContain('name="sessionId"');
    expect(html).toContain('value="session-1"');
  });

  it("requires the typed phrase before the destructive confirm unlocks", () => {
    const html = renderToStaticMarkup(
      React.createElement(ConfirmPrompt, {
        ...deleteProps,
        confirmation: {
          label: "输入你的用户名 @alice 以确认",
          expected: "alice",
          placeholder: "alice",
        },
        id: "confirm-panel",
        onCancel: () => {},
      }),
    );

    expect(html).toContain('name="confirmation"');
    expect(html).toContain('type="text"');
    expect(html).toContain("输入你的用户名 @alice 以确认");
    // Empty input means only the confirm button is disabled; cancel stays live.
    expect(html.match(/disabled=""/g)).toHaveLength(1);
    expect(html).toMatch(
      /<button[^>]*type="submit"[^>]*disabled=""[^>]*>\s*确认删除账户/,
    );
  });

  it("locks the typed confirmation input while submitting", () => {
    navigation.state = "submitting";
    const html = renderToStaticMarkup(
      React.createElement(ConfirmPrompt, {
        ...deleteProps,
        confirmation: {
          label: "输入你的用户名 @alice 以确认",
          expected: "alice",
        },
        id: "confirm-panel",
        onCancel: () => {},
      }),
    );

    // Input + confirm + cancel.
    expect(html.match(/disabled=""/g)).toHaveLength(3);
    expect(html).toContain("正在删除…");
  });
});

describe("isConfirmationSatisfied", () => {
  it("matches only the exact phrase, ignoring surrounding whitespace", () => {
    expect(isConfirmationSatisfied("alice", "alice")).toBe(true);
    expect(isConfirmationSatisfied("  alice  ", "alice")).toBe(true);
    expect(isConfirmationSatisfied("alice ", "alice")).toBe(true);
    expect(isConfirmationSatisfied("alicex", "alice")).toBe(false);
    expect(isConfirmationSatisfied("", "alice")).toBe(false);
  });
});
