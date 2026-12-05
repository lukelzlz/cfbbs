/**
 * Destructive account actions are irreversible (soft delete) or disruptive
 * (every device is signed out), so the UI asks the user to retype a phrase and
 * the action re-checks the same phrase. Keeping the expected values here means
 * the form and the server cannot drift apart.
 */
export const REVOKE_ALL_SESSIONS_CONFIRMATION = "全部退出";

export function isValidDestructiveConfirmation(input: {
  intent: string;
  confirmation: string;
  username: string;
}): boolean {
  if (input.intent === "revoke-all") {
    return input.confirmation === REVOKE_ALL_SESSIONS_CONFIRMATION;
  }
  if (input.intent === "delete-account") {
    return input.username.length > 0 && input.confirmation === input.username;
  }
  return true;
}
