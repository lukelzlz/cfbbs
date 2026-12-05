import { describe, expect, it } from "vitest";

import {
  isValidDestructiveConfirmation,
  REVOKE_ALL_SESSIONS_CONFIRMATION,
} from "@/modules/identity/destructive-confirmation";

describe("destructive account confirmation", () => {
  it("accepts only the typed username for account deletion", () => {
    const base = { intent: "delete-account", username: "alice" };

    expect(
      isValidDestructiveConfirmation({ ...base, confirmation: "alice" }),
    ).toBe(true);
    expect(
      isValidDestructiveConfirmation({ ...base, confirmation: "Alice" }),
    ).toBe(false);
    expect(isValidDestructiveConfirmation({ ...base, confirmation: "" })).toBe(
      false,
    );
  });

  it("rejects account deletion when the session has no username", () => {
    expect(
      isValidDestructiveConfirmation({
        intent: "delete-account",
        confirmation: "",
        username: "",
      }),
    ).toBe(false);
  });

  it("accepts only the fixed phrase for revoking every session", () => {
    const base = { intent: "revoke-all", username: "alice" };

    expect(
      isValidDestructiveConfirmation({
        ...base,
        confirmation: REVOKE_ALL_SESSIONS_CONFIRMATION,
      }),
    ).toBe(true);
    for (const confirmation of ["", "全部退出 ", "revoke-all", "退出"]) {
      expect(isValidDestructiveConfirmation({ ...base, confirmation })).toBe(
        false,
      );
    }
  });

  it("does not constrain intents that have no confirmation step", () => {
    expect(
      isValidDestructiveConfirmation({
        intent: "revoke-session",
        confirmation: "",
        username: "alice",
      }),
    ).toBe(true);
  });
});
