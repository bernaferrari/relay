import type { FailureCategory, RunOutcome } from "@relay/protocol";
import type { JobErrorCode } from "../session/session-contract.js";

/** Diagnosis made by the operation that observed the failure. Only the stable
 * reason crosses a campaign boundary. User-facing text is never a discriminator. */
const failures = {
  "target-unavailable": ["harness-failure", "environment", "DEVICE_MISSING"],
  "account-unavailable": ["harness-failure", "environment", "ACCOUNT_SWITCH_FAILED"],
  "lease-unavailable": ["harness-failure", "environment", "ACTION_FAILED"],
  "review-required": ["uncertain", "review-required", "ACTION_FAILED"],
  "inspection-unavailable": ["harness-failure", "environment", "ACTION_FAILED"],
  "target-unproven": ["harness-failure", "target-state", "ACTION_FAILED"],
  "input-uncertain": ["uncertain", "action", "ACTION_FAILED"],
  "locator-failed": ["harness-failure", "locator", "ACTION_FAILED"],
  "completion-timeout": ["harness-failure", "completion", "TIMEOUT"],
  "response-incomplete": ["harness-failure", "completion", "ACTION_FAILED"],
  "extraction-failed": ["harness-failure", "extraction", "ACTION_FAILED"],
  "inbox-unavailable": ["uncertain", "environment", "ACTION_FAILED"],
  "inbox-blocked": ["uncertain", "extraction", "ACTION_FAILED"],
  "judge-unavailable": ["harness-failure", "environment", "ACTION_FAILED"],
  "judge-uncertain": ["uncertain", "judge-uncertainty", "ACTION_FAILED"],
  "semantic-assertion": ["product-failure", "semantic-assertion", "ACTION_FAILED"],
  "visual-assertion": ["product-failure", "visual-assertion", "ACTION_FAILED"],
  "deterministic-assertion": ["product-failure", "deterministic-assertion", "ACTION_FAILED"],
} as const satisfies Record<string, readonly [RunOutcome, FailureCategory, JobErrorCode]>;

export type RunFailureKind = keyof typeof failures;

export function isRunFailureKind(value: unknown): value is RunFailureKind {
  return typeof value === "string" && Object.hasOwn(failures, value);
}

export function failureDetails(kind: RunFailureKind) {
  const [outcome, failureCategory, errorCode] = failures[kind];
  return { outcome, failureCategory, errorCode };
}

export class RunFailure extends Error {
  constructor(
    readonly failureKind: RunFailureKind,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "RunFailure";
  }
}
