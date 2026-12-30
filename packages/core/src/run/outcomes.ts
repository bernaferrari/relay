import type { FailureCategory, RunOutcome, RunReview } from "@relay/protocol";

import { failureDetails, RunFailure } from "./run-failure.js";
import { InputOutcomeUnknownError } from "../device/input-not-dispatched.js";
import {
  IosMutationOutcomeUnknownError,
  IosMutationRejectedError,
} from "../ios/ios-mutation-errors.js";
import { GroundingError } from "../discovery/grounding-error.js";

export type ClassifiedOutcome = { outcome: RunOutcome; failureCategory?: FailureCategory };

// Only legacy failures need message classification. Never treat quoted application
// text as a diagnosis, even when the label contains escaped quotation marks.
export function diagnosticText(message: string): string {
  return message
    .replace(/"(?:\\.|[^"\\])*"|‘[^’]*’|“[^”]*”|'(?:\\.|[^'\\])*'/gu, " ")
    .toLowerCase();
}

export function knownRunFailure(error: unknown) {
  const visited = new Set<Error>();
  while (error instanceof Error && !visited.has(error)) {
    visited.add(error);
    if (error instanceof RunFailure) return failureDetails(error.failureKind);
    if (
      error instanceof InputOutcomeUnknownError ||
      error instanceof IosMutationOutcomeUnknownError
    )
      return failureDetails("input-uncertain");
    if (error instanceof GroundingError || error instanceof IosMutationRejectedError)
      return failureDetails("locator-failed");
    error = error.cause;
  }
}

export function classifyRunOutcome(
  input: {
    status: string;
    error?: string;
    errorCode?: string;
    review?: RunReview;
  },
  error?: unknown,
): ClassifiedOutcome {
  if (input.review?.status === "pending" || input.review?.status === "rejected") {
    return { outcome: "uncertain", failureCategory: "review-required" };
  }
  if (input.status === "ok" || input.status === "healed") return { outcome: "passed" };
  if (input.status === "cancelled" || input.errorCode === "CANCELLED")
    return { outcome: "cancelled" };

  const known = knownRunFailure(error);
  if (known) return { outcome: known.outcome, failureCategory: known.failureCategory };
  const cause = diagnosticText(input.error ?? "");
  if (/input outcome unknown:|may already have reached the device/.test(cause)) {
    return { outcome: "uncertain", failureCategory: "action" };
  }
  if (/^the ios [\w-]+ was rejected before input:/.test(cause)) {
    return { outcome: "harness-failure", failureCategory: "locator" };
  }
  // Infrastructure is causal when an assertion could not obtain trustworthy
  // target evidence. Check it before assertion wording because lower layers
  // often preserve both messages (for example, "expect-screen ... session
  // disconnected"). Such a run did not prove a product regression.
  if (
    input.errorCode === "DEVICE_MISSING" ||
    /\b(?:device|session|connection)\b[^:;\n]{0,30}\b(?:lost|missing|disconnected|unavailable|closed|refused|reset|not found|offline)\b|\badb\b.*(?:failed|error|offline|not found)/.test(
      cause,
    )
  ) {
    return { outcome: "harness-failure", failureCategory: "environment" };
  }
  if (input.errorCode === "INTERNAL") {
    return { outcome: "harness-failure", failureCategory: "harness-defect" };
  }
  if (/^inbox blocked:.*(?:not found|revoked|requires|not connected)/.test(cause)) {
    return { outcome: "uncertain", failureCategory: "environment" };
  }
  if (/^inbox blocked:/.test(cause)) {
    return { outcome: "uncertain", failureCategory: "extraction" };
  }
  if (/^inbox:/.test(cause)) {
    return { outcome: "harness-failure", failureCategory: "extraction" };
  }
  if (/extract:/.test(cause)) {
    return { outcome: "harness-failure", failureCategory: "extraction" };
  }
  if (/wait-for:|response completion/.test(cause)) {
    return { outcome: "harness-failure", failureCategory: "completion" };
  }
  if (/tap failed|no strategy matched|no match/.test(cause)) {
    return { outcome: "harness-failure", failureCategory: "locator" };
  }
  if (/judge unavailable/.test(cause)) {
    return { outcome: "harness-failure", failureCategory: "environment" };
  }
  if (/judge uncertain|insufficient evidence|judge disagreement/.test(cause)) {
    return { outcome: "uncertain", failureCategory: "judge-uncertainty" };
  }
  if (/semantic assertion/.test(cause)) {
    return { outcome: "product-failure", failureCategory: "semantic-assertion" };
  }
  if (/visual assertion/.test(cause)) {
    return { outcome: "product-failure", failureCategory: "visual-assertion" };
  }
  if (/content assertion|expect(?:-screen)?:|layout assertion:.*\boverlaps\b/.test(cause)) {
    return { outcome: "product-failure", failureCategory: "deterministic-assertion" };
  }
  return { outcome: "harness-failure", failureCategory: "action" };
}
