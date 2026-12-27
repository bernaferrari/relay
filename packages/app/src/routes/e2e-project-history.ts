import type { E2EExecution, E2EProject } from "@relay/protocol";
import type { RunState } from "../components/run-status";

type Case = E2EProject["tests"][number];
type Summary = NonNullable<E2EExecution["latestCases"]>[number];

const outcomes = {
  failed: ["Failed", "failed"],
  blocked: ["Could not run", "blocked"],
  flaky: ["Flaky", "review"],
  cancelled: ["Cancelled", "cancelled"],
  incomplete: ["Incomplete", "review"],
  missing: ["No result", "not-run"],
  passed: ["Passed", "passed"],
  skipped: ["Skipped", "not-run"],
} as const satisfies Record<string, readonly [string, RunState]>;
type Outcome = keyof typeof outcomes;
type Latest = { outcome: Outcome; runId?: string; startedAt?: number };

export function resultOutcome(
  result: Pick<Summary, "status" | "upstreamStatus">,
  execution: E2EExecution,
): Outcome {
  const { status, upstreamStatus } = result;
  if (status === "failed" || status === "blocked" || status === "cancelled") return status;
  if (upstreamStatus === "flaky") return "flaky";
  if (execution.status !== "complete") return "incomplete";
  return status === "succeeded" && (!upstreamStatus || upstreamStatus === "passed")
    ? "passed"
    : "incomplete";
}

// Use the upstream pair ID, which distinguishes targets and agents with the same title.
// Choosing a historical execution never changes the latest status of a case.
export function latestCases(
  tests: readonly Case[],
  executions: readonly E2EExecution[],
  detail?: E2EExecution,
) {
  const byId = new Map<string, Latest>();
  for (const execution of executions) {
    const current = detail?.id === execution.id ? detail : execution;
    const linked = current.results ?? current.latestCases ?? [];
    const runIds = new Set(current.runIds);
    for (const result of linked) {
      const id = result.caseId;
      if (!id || byId.has(id) || !runIds.has(result.runId)) continue;
      byId.set(id, {
        outcome: resultOutcome(result, current),
        runId: result.runId,
        startedAt: current.startedAt,
      });
    }
    // A later interrupted single-case run can have no retained result at all.
    if (
      current.selectedCaseId &&
      !byId.has(current.selectedCaseId) &&
      current.status !== "running" &&
      current.status !== "importing"
    )
      byId.set(current.selectedCaseId, { outcome: "incomplete", startedAt: current.startedAt });
  }
  const counts = new Map<Outcome, number>();
  const rows = tests.map((test) => {
    const latest: Latest =
      test.disposition === "skip"
        ? { outcome: "skipped" }
        : (byId.get(test.id) ?? { outcome: "missing" });
    counts.set(latest.outcome, (counts.get(latest.outcome) ?? 0) + 1);
    const [label, state] = outcomes[latest.outcome];
    return { test, ...latest, label, state };
  });
  const filters = (Object.keys(outcomes) as Outcome[])
    .filter((key) => counts.has(key))
    .map((key) => ({
      key,
      label: outcomes[key][0] + " (" + counts.get(key) + ")",
      matches: (row: (typeof rows)[number]) => row.outcome === key,
    }));
  return { rows, filters };
}
