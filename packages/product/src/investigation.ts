/** Classify observations, never change the server verdict. A matching symptom
 * is useful for triage but is not proof of a common root cause. */
export type FailureSignal = {
  status: "failed" | "blocked";
  reason?: string;
  step?: { title: string; kind?: "check" | "action"; expected?: string; saw?: string };
};

export const investigationGuidance = {
  authentication: {
    label: "Sign-in interrupted",
    action: "Check the test account and finish sign-in before running again.",
  },
  infrastructure: {
    label: "Environment unavailable",
    action: "Check the device, worker and network before running again.",
  },
  selector: {
    label: "Control not found",
    action:
      "Compare the recorded control with the latest screen. Verify any edit with the same checks.",
  },
  assertion: {
    label: "Check failed",
    action: "Compare the expected result with the captured screen and reproduce on the same build.",
  },
  blocked: {
    label: "Run blocked",
    action: "Open the run and check the last completed step and setup.",
  },
  failure: {
    label: "Test failed",
    action: "Inspect the first failing step before repeating this test.",
  },
} as const;

function category(signal: FailureSignal): keyof typeof investigationGuidance {
  const observed = [signal.reason, signal.step?.saw].join(" ").replaceAll("_", " ");
  if (
    /\b(?:needs? relogin|signed out|not signed in|(?:session|token|credentials?) expired|expired (?:session|credentials?|token)|(?:authentication|login|sign[ -]?in) (?:required|pending|expired|blocked|timed out)|waiting for (?:browser )?(?:sign[ -]?in|login|verification code)|credentials? (?:missing|unavailable))\b/iu.test(
      observed,
    )
  )
    return "authentication";
  if (observed.includes("couldn’t prepare the test environment")) return "infrastructure";
  if (observed.includes("couldn’t find the expected control")) return "selector";
  if (observed.includes("check didn’t match")) return "assertion";
  if (
    /\b(?:ECONNREFUSED|ECONNRESET|ENOTFOUND|device (?:offline|disconnected|unavailable)|no (?:available )?(?:worker|device)s?|worker (?:offline|unavailable|lost)|browser (?:has been closed|disconnected|crashed)|connection refused)\b/iu.test(
      observed,
    )
  )
    return "infrastructure";
  if (
    /\b(?:(?:selector|locator|element|control|button) .{0,100}?(?:not found|did not match|timed out|missing)|no (?:matching )?(?:element|control|locator)|could not (?:find|locate) (?:the )?(?:button|element|control)|strict mode violation)\b/iu.test(
      observed,
    )
  )
    return "selector";
  if (signal.status === "blocked") return "blocked";
  return signal.step?.kind === "check" ||
    signal.step?.expected ||
    /\b(?:assertion|check failed|expected)\b/iu.test(observed)
    ? "assertion"
    : "failure";
}

export function investigateFailure(signal: FailureSignal) {
  const kind = category(signal);
  const text = [signal.reason, signal.step?.title, signal.step?.expected, signal.step?.saw].map(
    (part) => part?.trim().replace(/\s+/gu, " ") ?? "",
  );
  // No evidence, or just a generic verdict, cannot connect unrelated tests.
  const specific =
    text.slice(1).some(Boolean) ||
    (Boolean(text[0]) &&
      !/^(?:A check didn’t match the recorded result|Relay couldn’t find the expected control|The response timed out)\.$/u.test(
        text[0]!,
      ) &&
      !/^(?:(?:the )?(?:run|test|step|check|assertion) )?(?:failed|blocked|could not run|timed out|timeout|error)[.!]?$/iu.test(
        text[0]!,
      ));
  return {
    kind,
    ...investigationGuidance[kind],
    signature: specific ? JSON.stringify([signal.status, kind, ...text]) : undefined,
  };
}
