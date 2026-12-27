import {
  investigationGuidance,
  investigateFailure,
  firstStepDifference,
  triageFailure,
} from "@relay/product/investigation";
import { ciExitCode, ciTotals, type CiReport } from "./ci-command.js";
import type { CiInvestigation } from "./ci-investigations.js";
import type { CiSkipped, Verdict } from "./everyday-format.js";
import {
  playwrightVerdict,
  type importPlaywrightResults,
  type PlaywrightTest,
} from "./playwright-import.js";

type Imported = Awaited<ReturnType<typeof importPlaywrightResults>>;
type Finding = Omit<CiInvestigation, "cases"> & {
  cases: (CiInvestigation["cases"][number] & {
    source: { file: string; line: number };
    attempts: number;
  })[];
};

// Never infer an account problem from arbitrary page text in an assertion.
// Use the importer's typed classification, and keep raw errors out of PR comments.
function category(result: ReturnType<typeof playwrightVerdict>): CiInvestigation["kind"] {
  switch (result.failureCategory) {
    case "target-state":
      return "authentication";
    case "environment":
      return "infrastructure";
    case "locator":
      return "selector";
    case "deterministic-assertion":
      return "assertion";
    default:
      return result.status === "blocked" ? "blocked" : "failure";
  }
}

function observe(test: PlaywrightTest, run: Imported["runs"][number], index: number) {
  const attempt = test.attempts[index]!;
  // Native retries share a Run ID. Compare the actual attempt records, never
  // pass the same Run twice to the saved-test reproduction checker.
  const result = playwrightVerdict({
    ...test,
    attempts: [attempt],
    outcome:
      attempt.status === "skipped"
        ? "skipped"
        : attempt.status === test.expectedStatus
          ? "expected"
          : "unexpected",
  });
  const kind = category(result);
  const status =
    result.status === "succeeded"
      ? "passed"
      : result.status === "cancelled"
        ? "cancelled"
        : result.status === "failed"
          ? "failed"
          : "blocked";
  const step =
    attempt.steps.find((item) => item.api === "expect" && item.error) ??
    attempt.steps.find((item) => item.error);
  const reason = result.error;
  const specific =
    reason &&
    reason.length < 4096 &&
    !reason.includes("withheld by the redaction policy") &&
    investigateFailure({ status: status === "blocked" ? "blocked" : "failed", reason }).signature;
  const signature = specific
    ? JSON.stringify([test.target, kind, specific, step?.api, step?.title])
    : undefined;
  const verdict: Verdict = {
    runId: run.id,
    title: run.title,
    device: test.target,
    status,
    summary:
      status === "passed"
        ? "Passed"
        : status === "cancelled"
          ? "Cancelled"
          : investigationGuidance[kind].label,
    durationMs: attempt.duration,
    steps: [],
  };
  const steps = attempt.steps.map((item) => ({
    title: item.title,
    status: item.skipped ? "skipped" : item.error ? "failed" : "passed",
    kind: item.api,
  }));
  return { kind, verdict, signature, steps };
}

/** A Playwright suite retains native outcomes by default. In reproduction
 * mode the original failure is the gate, even if a worker retry recovered. */
export function playwrightCiReport(
  imported: Imported,
  options: {
    name?: string;
    sourceRevision?: CiReport["sourceRevision"];
    reproduce: boolean;
    code: number;
  },
) {
  const groups = new Map<string, Finding>();
  const verdicts: Verdict[] = [];
  const skipped: CiSkipped[] = [];
  for (const [index, test] of imported.tests.entries()) {
    const run = imported.runs[index]!;
    if (
      test.outcome === "skipped" ||
      !test.attempts.length ||
      (test.outcome === "expected" && test.expectedStatus !== "passed")
    ) {
      skipped.push({
        testId: test.id,
        name: run.title,
        reason: test.outcome === "expected" ? "Expected failure" : "Skipped by Playwright",
      });
      continue;
    }
    const attempts = test.attempts.map((_, i) => observe(test, run, i));
    const first = attempts[0]!;
    const last = attempts.at(-1)!;
    const failed = first.verdict.status === "failed" || first.verdict.status === "blocked";
    const gate = options.reproduce && failed ? first : last;
    verdicts.push({
      ...gate.verdict,
      durationMs: test.attempts.reduce((sum, attempt) => sum + attempt.duration, 0),
      ...(test.outcome === "flaky" && last.verdict.status === "passed"
        ? {
            summary:
              gate === first ? first.verdict.summary + " · passed on retry" : "Passed on retry",
          }
        : {}),
    });
    const issue = failed ? first : last;
    if (issue.verdict.status !== "failed" && issue.verdict.status !== "blocked") continue;
    const key = issue.signature ?? run.id;
    const finding = groups.get(key) ?? {
      kind: issue.kind,
      ...investigationGuidance[issue.kind],
      cases: [],
    };
    const retry = attempts.length > 1 && failed;
    const outcome =
      last.verdict.status === "passed"
        ? "passed"
        : attempts.some((item) => !item.signature || item.verdict.status === "cancelled")
          ? "inconclusive"
          : attempts.every((item) => item.signature === first.signature)
            ? "matched"
            : "changed";
    const firstError = issue.steps.findIndex((item) => item.status === "failed");
    finding.cases.push({
      testId: test.id,
      runId: run.id,
      name: run.title,
      source: { file: test.file, line: test.line },
      attempts: attempts.length,
      triage: {
        ...triageFailure(issue.kind, retry ? outcome : undefined),
        ...(firstError >= 0 ? { firstFailedStep: firstError + 1 } : {}),
        ...(retry && outcome !== "inconclusive"
          ? { firstDifference: firstStepDifference(first.steps, last.steps) }
          : {}),
      },
      ...(retry ? { repeat: { outcome, verdict: last.verdict } } : {}),
    });
    groups.set(key, finding);
  }
  const interrupted = imported.status === "interrupted";
  // A broken global teardown, runner crash or empty selection cannot become
  // a green check simply because the individual tests passed.
  if (
    (interrupted ||
      options.code ||
      imported.errors.length ||
      imported.status !== "passed" ||
      !verdicts.length) &&
    !verdicts.some((v) => v.status !== "passed")
  ) {
    verdicts.push({
      runId: "",
      title: "Playwright suite",
      status: interrupted ? "cancelled" : "blocked",
      summary: !verdicts.length
        ? "No test verified the product."
        : "Check the Playwright runner and global setup or teardown.",
      steps: [],
    });
  }
  const totals = ciTotals(verdicts, skipped.length);
  const report = {
    schemaVersion: 1,
    kind: "relay-ci",
    app: { id: "playwright:" + imported.suiteId, name: options.name || "Playwright" },
    sourceRevision: options.sourceRevision,
    totals,
    verdicts,
    skipped,
    investigations: [...groups.values()],
  } satisfies CiReport;
  return { report, exitCode: ciExitCode(totals, interrupted) };
}
