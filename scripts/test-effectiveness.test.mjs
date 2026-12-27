import assert from "node:assert/strict";
import test from "node:test";
import { scoreEffectiveness } from "./test-effectiveness.mjs";

function sample() {
  return [
    { name: "baseline", expected: "pass", result: "passed" },
    { name: "slow-confirmation", expected: "pass", result: "passed" },
    ...[
      ["wrong-route", "Route"],
      ["wrong-total", "Total"],
      ["missing-button", "Reserve"],
      ["sold-out", "Confirmation"],
    ].map(([name, check]) => ({ name, expected: check, failed: check, result: "detected" })),
  ];
}
test("a surviving mutation lowers the score and fails the gate", () => {
  const rows = sample();
  assert.equal(scoreEffectiveness(rows).detectionRate, 1);
  rows[3] = { ...rows[3], failed: undefined, result: "missed" };
  assert.equal(scoreEffectiveness(rows).detectionRate, 0.75);
  assert.equal(scoreEffectiveness(rows).status, "failed");
});
test("bad controls, missing evidence and failures at unrelated checks withhold the score", () => {
  const rows = sample();
  for (const results of [
    [],
    rows.slice(1),
    [...rows, rows[2]],
    rows.map((r, i) => (i === 1 ? { ...r, result: "false-alarm" } : r)),
    rows.map((r, i) => (i === 2 ? { ...r, failed: "Total" } : r)),
    rows.map((r, i) => (i === 3 ? { ...r, result: "inconclusive" } : r)),
  ]) {
    assert.equal(scoreEffectiveness(results).detectionRate, null);
    assert.equal(scoreEffectiveness(results).status, "inconclusive");
  }
});
