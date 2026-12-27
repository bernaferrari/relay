import { AgentError, expect, type Screen } from "e2e";
import { isE2EError } from "e2e/runner";

/** Leave browser credentials with the operator. A missing chat control by itself
 * cannot distinguish a pending sign-in from a broken signed-in app. */
export async function waitForDesktopSession(screen: Screen, timeout = 300_000) {
  try {
    await expect(screen.getByRole("button", "New Chat")).toBeVisible({ timeout });
  } catch (error) {
    if (
      !isE2EError(error) ||
      error.code !== "ASSERTION_FAILED" ||
      error.details?.matches !== 0 ||
      !(await screen.getByRole("button", "Log In").isVisible())
    )
      throw error;
    throw new AgentError(
      "AUTH_CREDENTIAL_UNAVAILABLE",
      "The desktop app is still signed out. Run again and finish sign-in in the browser within five minutes.",
      { blocked: true },
    );
  }
}
