import http from "node:http";
import {
  applyRunRetention,
  buildCompatibilityReport,
  buildSoakReport,
  enqueueJob,
  listJobs,
  listPersistedReportRuns,
  listPersistedRunSummariesPage,
  listRunSummariesPage,
  readTarget,
  findDurableWorkflowsByResources,
  runsRoot,
  runSummaryLineage,
  runStorageHealth,
  setRunPinned,
  rebuildRunCatalog,
  RunListCursorError,
} from "@relay/core";
import { assertTargetControl } from "../access-control.js";
import { parseRouteOperationInput } from "../operations.js";
import { type RequestContext } from "../security.js";
import { HttpError, json, matchPath, parseJsonOperationInput } from "../http.js";
import { runVisibleToScope, loadScopedRun } from "./run-access.js";
import { handleRunRepairRoute } from "./run-repair-routes.js";
import { handleRunVisualRoute } from "./run-visual-routes.js";
import { handleRunReviewRoute } from "./run-review-routes.js";
import { handleRunShareManagementRoute } from "./run-share-management-routes.js";
import { handleRunEvidenceRoute } from "./run-evidence-routes.js";

export { loadScopedRun } from "./run-access.js";
export type RunRouteRuntime = {
  assertTargetControl: typeof assertTargetControl;
  enqueueJob: typeof enqueueJob;
  readTarget: typeof readTarget;
};

const defaultRunRouteRuntime: RunRouteRuntime = { assertTargetControl, enqueueJob, readTarget };

async function attachDurableWorkflowIds<T extends { runs: readonly { id: string }[] }>(
  page: T,
  scope: RequestContext,
): Promise<T & { runs: Array<T["runs"][number] & { workflowId?: string }> }> {
  const workflows = await findDurableWorkflowsByResources({
    organizationId: scope.organizationId,
    projectId: scope.projectId,
    workflowKind: "run-test",
    resourceKind: "job",
    resourceIds: page.runs.map((run) => run.id),
  });
  const runs = page.runs.map((run) => {
    const workflow = workflows.get(run.id);
    return workflow ? { ...run, workflowId: workflow.record.workflowId } : { ...run };
  });
  return { ...page, runs };
}

export type RunRouteContext = {
  method: string;
  pathname: string;
  url: URL;
  request: http.IncomingMessage;
  response: http.ServerResponse;
  scope: RequestContext;
  runtime?: Partial<RunRouteRuntime>;
};

function assertLocalMaintenance(scope: RequestContext): void {
  if (!scope.localTrusted) {
    throw new HttpError(403, "Run storage maintenance is available only on the local Relay host");
  }
}

async function handleBatchReport(context: RunRouteContext): Promise<boolean> {
  const { method, pathname, scope, response } = context;
  if (method !== "GET") return false;
  const matrix = matchPath(pathname, "/reports/matrix/:batchId");
  const match = matrix ?? matchPath(pathname, "/reports/soak/:batchId");
  if (!match) return false;
  const batchId = match.batchId!;
  const persisted = await listPersistedReportRuns({
    batchId,
    historyLimit: matrix ? 500 : 0,
    visible: (run) => runVisibleToScope(scope, run),
  });
  const live = listJobs(Number.MAX_SAFE_INTEGER).filter(
    (job) => (matrix || job.batchId === batchId) && runVisibleToScope(scope, job),
  );
  const byId = new Map([...persisted, ...live].map((run) => [run.id, run]));
  const runs = [...byId.values()];
  const report = matrix ? buildCompatibilityReport(runs, batchId) : buildSoakReport(runs, batchId);
  if (!report)
    throw new HttpError(
      404,
      matrix ? "Compatibility matrix report not found" : "Soak report not found",
    );
  json(response, 200, { report });
  return true;
}

export async function handleRunRoute(context: RunRouteContext): Promise<boolean> {
  const { method, pathname, url, request, response, scope } = context;
  const runtime = { ...defaultRunRouteRuntime, ...context.runtime };
  if (await handleBatchReport(context)) return true;
  if (!pathname.startsWith("/runs")) return false;
  if (method === "GET" && pathname === "/runs") {
    const input = parseRouteOperationInput("run.list", url);
    const query = {
      ...input,
      projectId: scope.projectId,
      cursor: input.cursor?.trim() || undefined,
    };
    try {
      const page = scope.localTrusted
        ? await listRunSummariesPage(query)
        : await listPersistedRunSummariesPage({ ...query, ownerId: scope.subject });
      json(response, 200, {
        ...(await attachDurableWorkflowIds(page, scope)),
        ...(scope.localTrusted ? { root: runsRoot() } : {}),
      });
    } catch (error) {
      if (error instanceof RunListCursorError) throw new HttpError(400, error.message);
      throw error;
    }
    return true;
  }

  if (await handleRunRepairRoute(context, runtime)) return true;
  if (method === "POST" && pathname === "/runs/catalog/rebuild") {
    assertLocalMaintenance(scope);
    json(response, 200, await rebuildRunCatalog(runsRoot()));
    return true;
  }

  if (method === "GET" && pathname === "/runs/storage") {
    assertLocalMaintenance(scope);
    json(response, 200, { policy: "disabled", health: await runStorageHealth(runsRoot()) });
    return true;
  }

  if (method === "POST" && pathname === "/runs/retention") {
    assertLocalMaintenance(scope);
    const url = new URL(request.url ?? pathname, "http://relay.local");
    const body = await parseJsonOperationInput(request, "run.retention.apply", url, {});
    json(response, 200, await applyRunRetention(runsRoot(), body));
    return true;
  }

  if (await handleRunShareManagementRoute(context)) return true;
  if (await handleRunEvidenceRoute(context)) return true;
  if (await handleRunVisualRoute(context)) return true;
  if (await handleRunReviewRoute(context)) return true;
  const pinMatch = matchPath(pathname, "/runs/:id/pin");
  if (method === "POST" && pinMatch) {
    await loadScopedRun(pinMatch.id!, scope);
    const pinUrl = new URL(request.url ?? pathname, "http://relay.local");
    const { pinned = true } = await parseJsonOperationInput(request, "run.pin.update", pinUrl, {
      runId: pinMatch.id!,
    });
    if (!(await setRunPinned(runsRoot(), pinMatch.id!, pinned))) {
      throw new HttpError(404, "Run not found");
    }
    json(response, 200, { ok: true, pinned });
    return true;
  }

  const persistedMatch = matchPath(pathname, "/runs/:id");
  if (method === "GET" && persistedMatch) {
    const run = await loadScopedRun(persistedMatch.id!, scope);
    const lineage = runSummaryLineage(run);
    json(response, 200, {
      run: { ...run, sourceTest: lineage.sourceTest, matrixCase: lineage.matrixCase },
    });
    return true;
  }

  return false;
}
