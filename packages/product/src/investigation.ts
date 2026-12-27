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

export type RepeatOutcome = "matched" | "changed" | "passed" | "inconclusive";

type EvidenceStep = {
  /** Only supply IDs that survive a replay, never per-run trace IDs. */
  id?: string;
  title: string;
  status: string;
  kind?: string;
  expected?: string;
  saw?: string;
};

/** Compare execution order. Never pair a repeated title with a later occurrence
 * or mistake a truncated trace for proof of a different UI result. The returned
 * position is one-based and safe to include in a redacted report. */
export function firstStepDifference(a: readonly EvidenceStep[], b: readonly EvidenceStep[]) {
  if (!a.length || !b.length) return;
  for (let index = 0; index < Math.max(a.length, b.length); index++) {
    const left = a[index];
    const right = b[index];
    const position = index + 1;
    if (!left || !right) return { position, reason: "length" as const };
    if (left.id !== right.id || left.kind !== right.kind || left.title !== right.title)
      return { position, reason: "step" as const };
    if (left.expected && right.expected && left.expected !== right.expected)
      return { position, reason: "expectation" as const };
    if (left.status !== right.status) return { position, reason: "outcome" as const };
    if (left.saw && right.saw && left.saw !== right.saw)
      return { position, reason: "observation" as const };
  }
}

/** Advice belongs to a single run, even when many runs share a symptom. It
 * cannot modify the gate, emit a repair or turn a matching error into a bug. */
export function triageFailure(kind: keyof typeof investigationGuidance, repeat?: RepeatOutcome) {
  if (repeat === "inconclusive")
    return {
      signal: "incomplete",
      label: "Comparison incomplete",
      action: "Check the target, missing evidence and pending reviews before comparing attempts.",
    } as const;
  if (repeat === "changed")
    return {
      signal: "changed",
      label: "Different symptoms",
      action: "Compare the first different step and confirm both attempts used the same data.",
    } as const;
  if (repeat === "passed")
    return {
      signal: "intermittent",
      label: "Possible intermittent failure",
      action:
        "Compare timing and setup across attempts. Repeat with reset data before changing the test.",
    } as const;
  if (repeat === "matched" && kind === "assertion")
    return {
      signal: "repeated-check",
      label: "Repeated check failure",
      action:
        "Verify the expected behavior against both captures. If the app is wrong, fix it and rerun the original check unchanged.",
    } as const;
  if (repeat === "matched" && kind === "selector")
    return {
      signal: "repeated-lookup",
      label: "Repeated control lookup failure",
      action:
        "Check whether the control moved or disappeared. Verify any reviewed replacement with the original assertions.",
    } as const;
  return { signal: kind, ...investigationGuidance[kind] };
}
