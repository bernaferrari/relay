import type { E2EExecution, E2EProject } from "@relay/protocol";
import { runFrameUri } from "../data/map-product-service";
import { testStatus, type MapRun, type ResultSummary } from "./history";
import { aggregate } from "./model";
import { resultOutcome } from "../routes/e2e-project-history";
import type { FlowStep, FlowCase, FlowStatus } from "./model";

type Result = NonNullable<E2EExecution["results"]>[number];

// Only join an ordered, exact prefix. If the code or the step order changed,
// the run remains available without attributing old evidence to new checks.
function reconcile(input: Result["mapSteps"], result: Result | undefined, status: FlowStatus) {
  // A historical label cannot prove that today's destination or check ran.
  const declarations = (result ? result.mapSteps : input) ?? [];
  const observed =
    result?.steps?.map(({ frameFile, ...step }) => ({
      ...step,
      frame: frameFile ? runFrameUri(result.runId, frameFile) : undefined,
    })) ?? [];
  const mismatch =
    declarations.length > 0 &&
    (observed.some((s, i) => s.label !== declarations[i]?.action) ||
      (observed.length > 0 && result?.stepsKind !== "named") ||
      (status === "passed" &&
        !!result?.steps &&
        !result.stepsTruncated &&
        declarations.length !== observed.length));
  let steps: FlowStep[] = [];
  if (mismatch || !declarations.length) steps = observed.map((s) => ({ ...s }));
  else
    steps = declarations.map(({ key, action, from, to, check }, i) => ({
      key,
      from,
      to,
      check,
      label: action,
      status: observed[i]?.status ?? "planned",
      startedAt: observed[i]?.startedAt,
      durationMs: observed[i]?.durationMs,
      frame: observed[i]?.frame,
      actions: observed[i]?.actions,
      actionsTruncated: observed[i]?.actionsTruncated,
    }));
  return {
    steps,
    mismatch,
    unbound: !!(result && !result.mapSteps && input?.length),
    truncated: result?.stepsTruncated,
  };
}

export function projectCases(project: E2EProject, execution?: E2EExecution): FlowCase[] {
  const run = execution?.projectId === project.id ? execution : undefined;
  const valid = new Set(run?.runIds);
  const results = new Map(
    run?.results
      ?.filter(
        (r) =>
          r.caseId &&
          valid.has(r.runId) &&
          (!run?.selectedCaseId || run.selectedCaseId === r.caseId),
      )
      .map((r) => [r.caseId, r]),
  );
  const variants = new Set(project.tests.map((t) => JSON.stringify([t.target, t.agent])));
  return project.tests.map((test) => {
    const result = results.get(test.id);
    const applicable = run && (!run.selectedCaseId || run.selectedCaseId === test.id);
    const active = applicable && (run.status === "importing" || run.status === "running");
    const outcome = result && run ? resultOutcome(result, run) : undefined;
    const status: FlowStatus =
      outcome && outcome !== "missing"
        ? outcome
        : test.disposition === "skip"
          ? "skipped"
          : active && run.selectedCaseId === test.id
            ? "running"
            : applicable && !active && (run.status !== "complete" || run.selectedCaseId === test.id)
              ? "incomplete"
              : "planned";
    const split = test.title.split(" · ");
    const group =
      test.titlePath.length > 1
        ? test.titlePath.slice(0, -1).join(" / ")
        : split.length > 1
          ? test.title.slice(0, test.title.indexOf(" · "))
          : test.file.replace(/^.*\//, "");
    const title =
      split.length > 1 && test.titlePath.length === 1 ? split.slice(1).join(" · ") : test.title;
    const target = test.target + (test.agent === "default" ? "" : " · " + test.agent);
    return {
      id: test.id,
      title,
      group: variants.size > 1 ? target + " / " + group : group,
      target,
      status,
      observation: result?.observation,
      finding: result?.finding,
      build: result?.build,
      initialState: result?.initialState,
      platform: result?.platform,
      durationMs: result?.durationMs,
      runId: result?.runId,
      finishedAt: result ? run?.finishedAt : undefined,
      ...reconcile(test.mapSteps, result, status),
    };
  });
}

export function projectRuns(
  project: E2EProject,
  saved: E2EExecution[],
  active?: E2EExecution,
): MapRun[] {
  const known = new Set(project.tests.map((t) => t.id));
  return saved
    .filter((e) => e.projectId === project.id)
    .map((entry) => {
      const execution = active?.id === entry.id && active.projectId === project.id ? active : entry;
      const valid = new Set(execution.runIds);
      const results = new Map<string, ResultSummary>();
      for (const r of execution.results ?? entry.caseHistory ?? entry.latestCases ?? []) {
        if (
          !r.caseId ||
          !known.has(r.caseId) ||
          !valid.has(r.runId) ||
          (execution.selectedCaseId && execution.selectedCaseId !== r.caseId)
        )
          continue;
        const status = resultOutcome(r, execution);
        if (status !== "missing")
          results.set(r.caseId, {
            status,
            durationMs: r.durationMs,
            ...(r.build && { build: r.build }),
            ...(r.initialState && { initialState: r.initialState }),
            ...(r.platform && { platform: r.platform }),
            ...(r.finding && { finding: r.finding }),
          });
      }
      const status = testStatus(
        execution.status === "complete"
          ? (execution.upstreamStatus ?? "complete")
          : execution.status,
        aggregate(Array.from(results.values(), (r) => r.status)),
      );
      return {
        id: execution.id,
        ...(execution.availableCaptures !== undefined && {
          availableCaptures: execution.availableCaptures,
        }),
        ...(execution.launchMode && { launchMode: execution.launchMode }),
        startedAt: execution.startedAt,
        status,
        results,
        durationMs:
          execution.finishedAt === undefined
            ? undefined
            : Math.max(0, execution.finishedAt - execution.startedAt),
      };
    });
}
