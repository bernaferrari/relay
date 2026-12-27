import assert from "node:assert/strict";
import test from "node:test";
import { runFailureSummary } from "./run-failure-summary.js";

test("only a fixed authentication summary reaches the run list", () => {
  const error = "Sign-in required. Do not show test-user@example.org or browser data.";
  assert.equal(runFailureSummary({ outcome: "harness-failure", error }), "Sign-in required.");
  assert.equal(runFailureSummary({ outcome: "product-failure", error }), undefined);
  assert.equal(
    runFailureSummary({ outcome: "harness-failure", error: "private@example.org" }),
    undefined,
  );
});
