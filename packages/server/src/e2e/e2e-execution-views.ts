import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { ImportOptions } from "@relay/e2e";
import { readPersistedRun, captureReviewQueueForRun } from "@relay/core";
import {
  maxE2EActionsPerExecution,
  maxE2EHistoryCases,
  type E2EProject,
  type E2EExecution,
} from "@relay/protocol";
import { casePath, stepHeading } from "./e2e-case-path.js";
import { readMapSnapshot } from "./e2e-map-snapshot.js";
import { finding, type ObservationIndex } from "./e2e-observations.js";
import { legacyActionParents } from "./e2e-step-parents.js";
export type ExecutionRecord = E2EExecution & {
  caseIndex?: E2EExecution["latestCases"];
  observations?: ObservationIndex;
  mapDigest?: string | null;
  output: string;
  evidence: string;
  requirements: Omit<ImportOptions, "directory">;
  configurationPath: string;
  scope: { projectId: string; ownerId: string };
};
export type Scope = ExecutionRecord["scope"];
function inScope(value: ExecutionRecord, scope: Scope) {
  return value.scope?.projectId === scope.projectId && value.scope.ownerId === scope.ownerId;
}

export function checkScope(value: ExecutionRecord, scope?: Scope) {
  if (scope && !inScope(value, scope))
    throw new Error("This execution belongs to another workspace or owner");
}

export function caseIndex(execution: E2EExecution): NonNullable<E2EExecution["latestCases"]> {
  return (execution.results ?? []).flatMap(
    ({
      caseId,
      runId,
      status,
      upstreamStatus,
      durationMs,
      finding,
      build,
      platform,
      initialState,
    }) =>
      caseId
        ? [
            {
              caseId,
              runId,
              status,
              upstreamStatus,
              durationMs,
              ...(finding && { finding }),
              ...(build && { build }),
              ...(platform && { platform }),
              ...(initialState && { initialState }),
            },
          ]
        : [],
  );
}

/** Projects stored and in-flight executions without exposing local evidence paths. */
export function createExecutionViews({
  root,
  record,
  records,
  project,
  progressPath,
  active,
  live,
}: {
  root: string;
  record(id: string): Promise<ExecutionRecord>;
  records(): Promise<ExecutionRecord[]>;
  project(id: string): Promise<E2EProject>;
  progressPath(id: string): string;
  active: ReadonlyMap<string, AbortController>;
  live: ReadonlyMap<string, ExecutionRecord>;
}) {
  const legacyIndexes = new Map<string, ReturnType<typeof caseIndex>>();
  let legacyRows = 0;
  function publicView(value: ExecutionRecord): E2EExecution {
    const {
      caseIndex: _caseIndex,
      mapDigest: _mapDigest,
      observations: _observations,
      output: _output,
      evidence: _evidence,
      requirements: _requirements,
      configurationPath: _configurationPath,
      scope: _scope,
      ...view
    } = value;
    // Import constructs the final result while it still owns the runner.
    // Pollers must not observe a terminal status until the case index is
    // durable and the next run can actually be admitted.
    if (active.has(value.id)) {
      if (view.status !== "running") view.status = "importing";
    } else if (view.status === "running" || view.status === "importing") {
      view.status = "interrupted";
    }
    return view;
  }
  async function execution(id: string, scope?: Scope, withPath = true): Promise<E2EExecution> {
    const value = live.get(id) ?? (await record(id));
    checkScope(value, scope);
    const view = publicView(value);
    let pending = 0,
      accepted = 0,
      issues = 0;
    const results: NonNullable<E2EExecution["results"]> = [];
    const plan =
      withPath && value.runIds.length ? await readMapSnapshot(root, value.mapDigest) : undefined;
    const historicalParents = legacyActionParents();
    let actionBudget = maxE2EActionsPerExecution;
    let stepBudget = 8192;
    for (const runId of value.runIds) {
      const run = await readPersistedRun(runId);
      if (
        !run ||
        run.id !== runId ||
        run.projectId !== value.scope.projectId ||
        run.ownerId !== value.scope.ownerId
      )
        continue;
      const metadata = run.artifacts.find((artifact) => artifact.kind === "e2e-execution")?.data as
        | {
            sourceProjectId?: unknown;
            resultId?: unknown;
            upstreamStatus?: unknown;
            reportHash?: unknown;
            upstreamRunId?: unknown;
            stepParentsSaved?: unknown;
          }
        | undefined;
      const own = metadata?.sourceProjectId === value.projectId;
      const caseId = own && typeof metadata?.resultId === "string" ? metadata.resultId : undefined;
      const mapSteps = caseId ? (plan === null ? [] : plan?.get(caseId)) : undefined;
      const parents =
        withPath &&
        caseId &&
        stepBudget > 0 &&
        metadata &&
        run.steps.some((step) => step.title.startsWith("test.step · "))
          ? await historicalParents(run, caseId, metadata)
          : undefined;
      const path = withPath && own ? casePath(run, stepBudget, actionBudget, parents) : undefined;
      stepBudget -= path?.steps?.length ?? 0;
      for (const step of path?.steps ?? []) actionBudget -= step.actions?.length ?? 0;
      const trace = caseId ? value.observations?.[caseId]?.observation : undefined;
      results.push({
        ...(trace && {
          build: trace.build,
          platform: trace.platform,
          initialState: trace.states[0]?.id,
          ...(withPath && { observation: trace }),
        }),
        ...((run.status === "failed" || run.status === "blocked") && {
          finding: finding(run.error, run.outcome),
        }),
        runId,
        title: run.title ?? "e2e result",
        status: run.status,
        ...path,
        ...(caseId ? { caseId } : {}),
        ...(mapSteps ? { mapSteps } : {}),
        ...(own && typeof metadata?.upstreamStatus === "string"
          ? { upstreamStatus: metadata.upstreamStatus }
          : {}),
        ...(run.status === "blocked" && run.error ? { blockedReason: run.error } : {}),
      });
      const q = captureReviewQueueForRun(run).summary;
      pending += q.pending;
      accepted += q.accepted;
      issues += q.issue;
    }
    if (view.status === "running") {
      try {
        const labels = JSON.parse(await readFile(progressPath(id), "utf8"));
        if (
          Array.isArray(labels) &&
          labels.length <= 8 &&
          labels.every((label) => typeof label === "string" && label.length <= 256)
        )
          view.activeSteps = labels.map(stepHeading);
      } catch {
        // No named steps have started yet, or progress is unavailable.
      }
    }
    return { ...view, results, pendingReview: pending, accepted, issues };
  }
  async function indexedCases(value: ExecutionRecord) {
    if (value.caseIndex) return value.caseIndex;
    if (!value.runIds.length) return [];
    // Pre-index executions only. Don't load the same evidence on every list poll.
    const cacheKey = createHash("sha256")
      .update(JSON.stringify([value.scope, value.projectId, value.id, value.status, value.runIds]))
      .digest("hex");
    const cached = legacyIndexes.get(cacheKey);
    if (cached) return cached;
    const cases = caseIndex(await execution(value.id, value.scope, false));
    if (
      !active.has(value.id) &&
      !legacyIndexes.has(cacheKey) &&
      cases.length <= maxE2EHistoryCases
    ) {
      while (legacyIndexes.size >= 100 || legacyRows + cases.length > maxE2EHistoryCases) {
        const [oldest, rows] = legacyIndexes.entries().next().value!;
        legacyIndexes.delete(oldest);
        legacyRows -= rows.length;
      }
      legacyIndexes.set(cacheKey, cases);
      legacyRows += cases.length;
    }
    return cases;
  }
  async function list(scope?: Scope) {
    const projects: E2EProject[] = [];
    for (const file of await readdir(join(root, "projects")).catch(() => []))
      if (file.endsWith(".json")) projects.push(await project(file.slice(0, -5)));
    const executions: E2EExecution[] = [];
    let remainingHistory = maxE2EHistoryCases;
    const seen = new Map<string, Set<string>>();
    for (const value of (await records())
      .filter((value) => !scope || inScope(value, scope))
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, 100)) {
      const known = seen.get(value.projectId) ?? new Set<string>();
      seen.set(value.projectId, known);
      const cases = await indexedCases(value);
      const latestCases = cases.filter(({ caseId }) => {
        if (known.has(caseId)) return false;
        known.add(caseId);
        return true;
      });
      // Keep a complete row set or omit it. A partial execution could look
      // like a skipped test or turn an older failed suite into a green one.
      const history = cases.length <= remainingHistory ? { caseHistory: cases } : {};
      if (history.caseHistory) remainingHistory -= cases.length;
      executions.push({ ...publicView(value), latestCases, ...history });
    }
    return { projects, executions };
  }

  return { execution, list };
}
