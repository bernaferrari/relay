import { plainRunReason } from "@relay/protocol";

/** The manifest error has already passed through credential and private-input
 * redaction. Keep only recognized check sentences in the broader list API.
 * plainRunReason can return an unrecognized driver message verbatim. */
export function runFailureSummary(run: {
  outcome?: unknown;
  error?: unknown;
  failureCategory?: unknown;
}): string | undefined {
  if (run.outcome !== "product-failure" && run.outcome !== "harness-failure") return;
  if (
    run.outcome === "harness-failure" &&
    typeof run.error === "string" &&
    /^Sign-in required(?:\.|$)/u.test(run.error)
  )
    return "Sign-in required.";
  const reason = typeof run.error === "string" ? plainRunReason(run.error) : undefined;
  if (reason && reason.length <= 256) {
    if (/^Expected “[^”]+”, but saw “[^”]+”\.$/u.test(reason)) return reason;
    if (
      /^Expected (?:“[^”]+”|the checked text) in (?:the recorded section|the page content|a sidebar), but found it only in (?:a different section|a sidebar|the page content)\.$/u.test(
        reason,
      )
    )
      return reason;
    if (
      /^Expected the “[^”]+” screen(?: within \d+ (?:s|min))?, but (?:it was on “[^”]+”|Relay didn’t recognize the screen it was on)\.$/u.test(
        reason,
      )
    )
      return reason;
  }
  switch (run.failureCategory) {
    case "deterministic-assertion":
      return "A check didn’t match the recorded result.";
    case "locator":
      return "Relay couldn’t find the expected control.";
    case "environment":
      return "Relay couldn’t prepare the test environment.";
    case "completion":
      return "The response timed out.";
    default:
      return;
  }
}
