import { RunFailure } from "./run-failure.js";
import { isTargetUnavailableError } from "../target/target-unavailable.js";
import { LayoutAssertionError } from "../recipe/recipe-layout-assertion.js";
import { classifyJobError } from "./report.js";
import {
  RecipeAssertionError,
  TargetVisibleWaitTimeoutError,
} from "../recipe/recipe-wait-policy.js";
import { GroundingError } from "../discovery/grounding-error.js";
import { InputOutcomeUnknownError } from "../device/input-not-dispatched.js";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { classifyRunOutcome } from "./outcomes.js";

describe("classifyRunOutcome", () => {
  it("keeps unacknowledged mutations uncertain instead of declaring a product failure", () => {
    for (const error of [
      "Input outcome unknown: tap failed: connection reset",
      "The iOS press may already have reached the device. Relay did not retry it.",
    ]) {
      assert.deepEqual(classifyRunOutcome({ status: "error", error }), {
        outcome: "uncertain",
        failureCategory: "action",
      });
    }
  });
  it("separates product assertions from harness failures", () => {
    assert.deepEqual(
      classifyRunOutcome({ status: "error", error: "semantic assertion: wrong country" }),
      { outcome: "product-failure", failureCategory: "semantic-assertion" },
    );
    assert.deepEqual(
      classifyRunOutcome({ status: "error", error: "tap failed: no strategy matched" }),
      { outcome: "harness-failure", failureCategory: "locator" },
    );
    assert.deepEqual(
      classifyRunOutcome({ status: "error", error: "expect-screen: reached a different screen" }),
      { outcome: "product-failure", failureCategory: "deterministic-assertion" },
    );
    assert.deepEqual(
      classifyRunOutcome({
        status: "error",
        error:
          "layout assertion: identifier description overlaps identifier primary-action by 240×22 px",
      }),
      { outcome: "product-failure", failureCategory: "deterministic-assertion" },
    );
  });

  it("keeps infrastructure causal when lower layers also report assertion text", () => {
    assert.deepEqual(
      classifyRunOutcome({
        status: "error",
        error: "expect-screen: assertion failed because device session connection was lost",
      }),
      { outcome: "harness-failure", failureCategory: "environment" },
    );
    assert.deepEqual(
      classifyRunOutcome({
        status: "error",
        error: "semantic assertion: target could not be evaluated",
        errorCode: "INTERNAL",
      }),
      { outcome: "harness-failure", failureCategory: "harness-defect" },
    );
  });

  it("preserves uncertainty and cancellation as distinct outcomes", () => {
    assert.deepEqual(
      classifyRunOutcome({ status: "error", error: "judge uncertain: insufficient evidence" }),
      { outcome: "uncertain", failureCategory: "judge-uncertainty" },
    );
    assert.deepEqual(
      classifyRunOutcome({
        status: "error",
        error: "visual judge unavailable: No model provider is configured",
      }),
      { outcome: "harness-failure", failureCategory: "environment" },
    );
    assert.deepEqual(
      classifyRunOutcome({
        status: "error",
        error:
          "judge uncertain: Primary judge unavailable: visual judge unavailable: No model provider is configured",
      }),
      { outcome: "harness-failure", failureCategory: "environment" },
    );
    assert.deepEqual(classifyRunOutcome({ status: "cancelled", errorCode: "CANCELLED" }), {
      outcome: "cancelled",
    });
  });

  it("treats a deferred capability as reviewable instead of green", () => {
    assert.deepEqual(
      classifyRunOutcome({
        status: "ok",
        review: {
          schemaVersion: 1,
          status: "pending",
          capability: "camera attachment",
          reason: "This workstation cannot inspect the captured image yet.",
          requestedAt: 1,
        },
      }),
      { outcome: "uncertain", failureCategory: "review-required" },
    );
  });
});

it("does not classify quoted application content as an infrastructure cause", () => {
  for (const error of [
    'expect: "My devices" not visible after 5s',
    'expect: "Sessions" still visible after 5s',
    'content assertion: status did not satisfy equals "No matches"',
  ]) {
    assert.deepEqual(classifyRunOutcome({ status: "error", error }), {
      outcome: "product-failure",
      failureCategory: "deterministic-assertion",
    });
  }
});

it("treats diagnostic phrases in quoted labels as application text", () => {
  for (const label of [
    "Insufficient evidence",
    "Judge unavailable",
    "Response completion",
    "Input outcome unknown:",
    "Visual assertion",
    "Extract:",
    "device offline",
    'A "judge unavailable" warning',
  ]) {
    const message = `expect: ${JSON.stringify(label)} not visible after 5s`;
    const errorCode = classifyJobError(message);
    assert.equal(errorCode, "ACTION_FAILED");
    assert.deepEqual(classifyRunOutcome({ status: "error", error: message, errorCode }), {
      outcome: "product-failure",
      failureCategory: "deterministic-assertion",
    });
  }
});

it("classifies original errors before reading display text and retains review precedence", () => {
  const message = "device disconnected";
  const error = new RecipeAssertionError(message);
  const input = { status: "error", error: message, errorCode: classifyJobError(message, error) };
  assert.equal(input.errorCode, "ACTION_FAILED");
  assert.deepEqual(classifyRunOutcome(input, error), {
    outcome: "product-failure",
    failureCategory: "deterministic-assertion",
  });
  assert.deepEqual(classifyRunOutcome(input, new InputOutcomeUnknownError(message)), {
    outcome: "uncertain",
    failureCategory: "action",
  });
  assert.equal(classifyJobError(message, new TargetVisibleWaitTimeoutError(message)), "TIMEOUT");
  assert.deepEqual(classifyRunOutcome(input, new TargetVisibleWaitTimeoutError(message)), {
    outcome: "harness-failure",
    failureCategory: "completion",
  });
  assert.deepEqual(classifyRunOutcome(input, new GroundingError(message)), {
    outcome: "harness-failure",
    failureCategory: "locator",
  });
  assert.deepEqual(
    classifyRunOutcome(
      {
        ...input,
        review: {
          schemaVersion: 1,
          status: "pending",
          capability: "camera",
          reason: "needs review",
          requestedAt: 1,
        },
      },
      error,
    ),
    { outcome: "uncertain", failureCategory: "review-required" },
  );
});

it("keeps typed causes through wrappers even when the display text reports an unrelated failure", () => {
  const text = "device disconnected during account switch: timed out";
  for (const [error, outcome, failureCategory] of [
    [new LayoutAssertionError("overlap", text), "product-failure", "deterministic-assertion"],
    [new LayoutAssertionError("unavailable", text), "harness-failure", "locator"],
    [new RunFailure("semantic-assertion", text), "product-failure", "semantic-assertion"],
    [new RunFailure("visual-assertion", text), "product-failure", "visual-assertion"],
    [new RunFailure("judge-uncertain", text), "uncertain", "judge-uncertainty"],
    [new RunFailure("extraction-failed", text), "harness-failure", "extraction"],
  ] as const) {
    const wrapped = new Error(text, { cause: error });
    assert.equal(isTargetUnavailableError(wrapped), false);
    assert.equal(classifyJobError(text, wrapped), "ACTION_FAILED");
    assert.deepEqual(classifyRunOutcome({ status: "error", error: text }, wrapped), {
      outcome,
      failureCategory,
    });
  }
  const missing = new RunFailure("target-unavailable", "Session ended");
  assert.equal(isTargetUnavailableError(missing), true);
  assert.equal(classifyJobError(missing.message, missing), "DEVICE_MISSING");
  const cyclic = new Error("legacy");
  cyclic.cause = cyclic;
  assert.equal(isTargetUnavailableError(cyclic), false);
  assert.equal(classifyJobError(cyclic.message, cyclic), "ACTION_FAILED");
});
