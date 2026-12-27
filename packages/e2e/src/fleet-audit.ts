import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { fingerprint, sha } from "./fleet-plan.js";
import { readFleetParts, readPlan } from "./fleet-report.js";
import { readDispatch } from "./fleet-dispatch.js";
import { scheduledMismatch } from "./scheduled-plan.js";
import { utcStart, validateSuite, windowName, type Suite } from "./suite.js";

export const auditIssues = {
  missing: "No scheduled run found. Check the scheduler, worker availability and pool mount.",
  planning: "Planning failed. Check the coordinator log and discovery settings.",
  dispatch: "No matching dispatch. Verify the coordinator decision before recovery.",
  plan: "Plan missing or unreadable. Check the pool and runner version.",
  schedule: "Target or time limits differ. Check the suite and UTC window on each host.",
  coverage: "Too few tests. Review discovery on the selected target.",
  selection: "The case list changed. Compare the plan with the reviewed selection.",
  pending: "Unclaimed work remains. Check worker availability and capacity.",
  unfinished: "A claim has no result. Inspect the worker before repeating any actions.",
  invalid: "Evidence could not be verified. Inspect the original report and receipt.",
  duplicate: "An execution ID was reused. Inspect every affected window.",
  late: "Results arrived late. Review slow tests and available capacity.",
  infrastructure: "Check setup, runner errors and permissions on the affected workers.",
  tests: "Review failed, skipped or retried checks in the original report.",
};
type Issue = keyof typeof auditIssues;
type Window = {
  start: string;
  deadline: string;
  planned: number | null;
  reported: number;
  clean: number;
  state: "passed" | "missing" | "failed" | "incomplete";
  issues: Issue[];
};
type Options = { pool: string; suite: Suite; windows?: number; asOf?: number };

async function directory(path: string) {
  const info = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (info && !info.isDirectory()) throw Error("Expected a directory.");
  return Boolean(info);
}

function block(row: Window, issue: Issue) {
  row.state = issue === "missing" ? "missing" : "incomplete";
  if (!row.issues.includes(issue)) row.issues.push(issue);
}

// Keep only the small counters needed to invalidate *both* sides of a reused
// execution ID, even for large pools. Never retain reports across windows.
type Claim = { row: Window; reported: number; clean: number };

async function inspectWindow(
  pool: string,
  suite: Suite,
  start: number,
  deadline: number,
  claims: Map<string, Claim | null>,
) {
  const run = join(pool, windowName(start));
  const row: Window = {
    start: new Date(start).toISOString(),
    deadline: new Date(deadline).toISOString(),
    planned: null,
    reported: 0,
    clean: 0,
    state: "passed",
    issues: [],
  };
  let stage: Issue = "dispatch";
  async function inspect() {
    const decision = await readDispatch(pool, start);
    if (!decision) {
      const attempted = (await directory(run)) || (await directory(run + ".election"));
      return block(row, attempted ? "dispatch" : "missing");
    }
    if ("failed" in decision) return block(row, "planning");
    stage = "plan";
    if (!(await directory(run))) return block(row, "plan");
    const plan = await readPlan(run);
    const mismatch = scheduledMismatch(plan, suite, start, decision.digest);
    if (mismatch === "dispatch" || mismatch === "schedule") return block(row, mismatch);
    row.planned = plan.shards.reduce((total, s) => total + s.ids.length, 0);
    if (mismatch) return block(row, mismatch);

    stage = "invalid";
    const evidence = await readFleetParts(run);
    stage = "dispatch";
    const current = await readDispatch(pool, start);
    if (
      fingerprint(evidence.plan) !== decision.digest ||
      !current ||
      !("digest" in current) ||
      current.digest !== decision.digest
    )
      return block(row, "dispatch");
    stage = "invalid";
    for (const part of evidence.parts) {
      if (!("tests" in part)) {
        block(row, "duplicate" in part ? "duplicate" : part.status);
        continue;
      }
      const id = sha(part.runId);
      const previous = claims.get(id);
      if (previous !== undefined) {
        if (previous) {
          previous.row.reported -= previous.reported;
          previous.row.clean -= previous.clean;
          block(previous.row, "duplicate");
          claims.set(id, null);
        }
        block(row, "duplicate");
        continue;
      }
      const reported = part.tests.length;
      const passed = part.tests.filter((t) => t.clean).length;
      const clean = part.infrastructure || part.late ? 0 : passed;
      claims.set(id, { row, reported, clean });
      row.reported += reported;
      row.clean += clean;
      if (part.status === "failed") {
        if (row.state === "passed") row.state = "failed";
        if (part.late && !row.issues.includes("late")) row.issues.push("late");
        if (part.infrastructure && !row.issues.includes("infrastructure"))
          row.issues.push("infrastructure");
        if (passed < reported && !row.issues.includes("tests")) row.issues.push("tests");
      }
    }
  }
  try {
    await inspect();
  } catch {
    // Surface one broken window without leaking filenames or hiding other outages.
    block(row, stage);
  }
  return row;
}

/** Inspect exactly the expected closed UTC windows, even when the scheduler
 * never created a directory. No project code, summaries or artifact imports. */
export async function auditFleet({ pool, suite, windows = 8, asOf = Date.now() }: Options) {
  const workload = validateSuite(suite);
  const period = workload.periodMinutes * 60000;
  const through = utcStart(workload, asOf);
  if (
    !Number.isInteger(windows) ||
    windows < 1 ||
    windows > 128 ||
    !Number.isSafeInteger(asOf) ||
    through - windows * period < 0 ||
    asOf >= Date.UTC(10000, 0, 1)
  )
    throw Error("Invalid audit range.");
  if (!(await directory(pool))) throw Error("Missing audit pool.");
  const claims = new Map<string, Claim | null>();
  const rows: Window[] = [];
  // Newest first. Bound memory to one window of raw reports.
  for (let index = 0; index < windows; index++) {
    const deadline = through - index * period;
    rows.push(await inspectWindow(pool, workload, deadline - period, deadline, claims));
  }
  const counts = { passed: 0, failed: 0, incomplete: 0, missing: 0 };
  for (const row of rows) counts[row.state]++;
  const status =
    counts.incomplete || counts.missing
      ? ("incomplete" as const)
      : counts.failed
        ? ("failed" as const)
        : ("healthy" as const);
  return {
    status,
    asOf: new Date(asOf).toISOString(),
    closedThrough: new Date(through).toISOString(),
    minimumTests: workload.minimumTests,
    selectionLocked: Boolean(workload.selectionDigest),
    expected: windows,
    counts,
    windows: rows,
  };
}

export type FleetAudit = Awaited<ReturnType<typeof auditFleet>>;
