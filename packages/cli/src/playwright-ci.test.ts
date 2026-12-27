import { test } from "node:test";
import assert from "node:assert/strict";
import { playwrightCiReport } from "./playwright-ci.js";
import { playwrightVerdict, type PlaywrightTest } from "./playwright-import.js";

function fixture(id: string, errors: (string | null)[], target = "chrome"): PlaywrightTest {
  return {
    id,
    title: id,
    file: "checkout.spec.ts",
    line: 14,
    target,
    outcome: errors.at(-1) ? "unexpected" : errors.length > 1 ? "flaky" : "expected",
    expectedStatus: "passed",
    attempts: errors.map((error, i) => ({
      status: error ? "failed" : "passed",
      start: 100 + i * 100,
      duration: 45,
      error: error ?? undefined,
      steps: [],
      screenshots: [],
    })),
  };
}

function report(tests: PlaywrightTest[], reproduce = false, code = 0) {
  return playwrightCiReport(
    {
      suiteId: "suite",
      executionId: "abcd1234-1234-4321-abcd-000000000000",
      status: code ? "failed" : "passed",
      errors: [],
      tests,
      runs: tests.map((test) => ({
        id: "run-" + test.id,
        title: test.title,
        status: playwrightVerdict(test).status,
        outcome: test.outcome,
        attempts: test.attempts.length,
        frames: 0,
        error: test.attempts.at(-1)?.error,
      })),
    },
    { code, reproduce },
  );
}

test("keeps the original verdict when a repeat is blocked and reports the change", () => {
  const blocked = "Error: Sign-in required. Do not expose this detail.";
  const { report: result, exitCode } = report(
    [fixture("a", ["Error: Shop unavailable", blocked])],
    true,
    1,
  );
  assert.equal(exitCode, 1);
  assert.equal(result.totals.failed, 1);
  const entry = result.investigations[0]!.cases[0]!;
  assert.equal(entry.repeat?.outcome, "changed");
  assert.equal(entry.repeat?.verdict.status, "blocked");
  assert.deepEqual(entry.source, { file: "checkout.spec.ts", line: 14 });
  assert.doesNotMatch(JSON.stringify(result), /Do not expose/u);
});

test("never groups unavailable errors or treats a sign-in assertion as an account block", () => {
  const text = "Playwright error details withheld by the redaction policy.";
  const quoted = fixture("quote", ['Expected: "Sign-in required."']);
  quoted.attempts[0]!.steps.push({
    api: "expect",
    title: "expect.toBe",
    error: "Wrong text",
    skipped: false,
    start: 100,
    duration: 10,
  });
  const { report: result } = report([
    fixture("a", [text, text]),
    fixture("b", [text, text]),
    quoted,
  ]);
  assert.deepEqual(
    result.investigations.map((item) => item.kind),
    ["failure", "failure", "assertion"],
  );
  assert.equal(result.investigations[0]!.cases[0]!.repeat?.outcome, "inconclusive");
});

test("keeps matching sign-in failures on different targets separate", () => {
  const errors = ["Sign-in required.", "Sign-in required."];
  const { report: result, exitCode } = report([
    fixture("a", errors),
    fixture("b", errors),
    fixture("c", errors, "firefox"),
  ]);
  assert.equal(exitCode, 3);
  assert.deepEqual(
    result.investigations.map((item) => item.cases.length),
    [2, 1],
  );
  assert.equal(result.investigations[0]!.cases[0]!.repeat?.outcome, "matched");
});

test("blocks an empty selection, expected failures only, and failed teardown after passed tests", () => {
  const known = fixture("known", ["Expected failure"]);
  known.outcome = "expected";
  known.expectedStatus = "failed";
  assert.equal(report([]).exitCode, 3);
  assert.equal(report([known]).exitCode, 3);
  const clean = fixture("clean", [null]);
  assert.equal(report([known, clean]).exitCode, 0);
  const teardown = report([clean], false, 1);
  assert.equal(teardown.exitCode, 3);
  assert.equal(teardown.report.totals.blocked, 1);
});

test("reports the first changed Playwright step without including its name or error", () => {
  const run = fixture("checkout", ["first", null]);
  for (const attempt of run.attempts)
    attempt.steps.push({
      title: "private step name",
      api: "expect",
      error: attempt.error ? "private error" : undefined,
      start: attempt.start,
      duration: 3,
      skipped: false,
    });
  const { report: result, exitCode } = report([run], true);
  assert.equal(exitCode, 1);
  const triage = result.investigations[0]!.cases[0]!.triage;
  assert.equal(triage.firstFailedStep, 1);
  assert.equal(triage.signal, "intermittent");
  assert.deepEqual(triage.firstDifference, { position: 1, reason: "outcome" });
  assert.doesNotMatch(JSON.stringify(result), /private/);
});
