import assert from "node:assert/strict";
import { test } from "node:test";
import { firstStepDifference, triageFailure } from "./investigation.js";

test("differences align by execution order even when steps have the same title", () => {
  const a = { id: "first", title: "Next", status: "passed" };
  const b = { id: "second", title: "Next", status: "passed" };
  assert.equal(firstStepDifference([a], [a]), undefined);
  assert.equal(firstStepDifference([], [a]), undefined);
  assert.deepEqual(firstStepDifference([a, b], [a, a]), { position: 2, reason: "step" });
  assert.deepEqual(firstStepDifference([a, b], [a]), { position: 2, reason: "length" });
  assert.deepEqual(
    firstStepDifference([a, b], [a, { ...b, status: "failed", expected: "Success" }]),
    { position: 2, reason: "outcome" },
  );
  assert.deepEqual(firstStepDifference([{ ...a, saw: "Before" }], [{ ...a, saw: "After" }]), {
    position: 1,
    reason: "observation",
  });
  assert.deepEqual(
    firstStepDifference([{ ...a, expected: "Before" }], [{ ...a, expected: "After" }]),
    { position: 1, reason: "expectation" },
  );
});
test("repeated lookup failures need original checks and review, setup signals stay distinct", () => {
  const repeated = triageFailure("selector", "matched");
  assert.equal(repeated.signal, "repeated-lookup");
  assert.match(repeated.action, /original assertions/u);
  assert.equal(triageFailure("authentication", "matched").signal, "authentication");
  assert.equal(triageFailure("infrastructure").signal, "infrastructure");
  assert.equal(triageFailure("failure", "inconclusive").signal, "incomplete");
});
