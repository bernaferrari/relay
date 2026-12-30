import {
  buildCampaignRepairTarget,
  appMapTestExecutionSourceFromRun,
  campaignRepairPlanIdentity,
  campaignCheckRepairInput,
  campaignRepairProposal,
  currentOperationContext,
  listPersistedRuns,
  listCampaignRepairTargets,
  readAppMap,
  readPersistedRun,
  reconcileCampaignCheckRepair,
  summarizeCampaignRepairTarget,
  submitAppMapProposal,
} from "@relay/core";
import type { CampaignRepairTarget } from "@relay/protocol";
import { requireScopedAppMapTestExecution } from "../app-map/app-map-test-execution-guard.js";
import { applyRebasableAppMapMutation } from "../app-map/app-map-route-mutations.js";
import { assertEnqueueExecutionTargetRouteControl } from "../execution-target-route-control.js";
import { assertCurrentBrowserExecutionProfile } from "../browser/browser-execution-profile-admission.js";
import {
  browserJobTargetId,
  rejectBlockedClaimedBrowserJob,
} from "../claimed-browser-job-admission.js";
import { parseRouteOperationInput } from "../operations.js";
import { recordAudit, type RequestContext } from "../security.js";
import { HttpError, json, matchPath, parseJsonBody, parseJsonOperationInput } from "../http.js";
import { scopedCampaignRepairInput } from "./run-repair-input.js";
import type { RunRouteContext, RunRouteRuntime } from "./run-routes.js";
import { runVisibleToScope, loadScopedRun } from "./run-access.js";

async function currentCampaignRepairReconciliation(
  scope: RequestContext,
  run: NonNullable<Awaited<ReturnType<typeof readPersistedRun>>>,
  checkId: string,
) {
  const identity = campaignRepairPlanIdentity(run);
  if (!identity.appMapId || !identity.testId) return undefined;
  const map = await readAppMap(scope.projectId, identity.appMapId);
  const test = map?.tests[identity.testId];
  if (!map || !test) return undefined;
  return reconcileCampaignCheckRepair(run, checkId, map, test);
}

export async function handleRunRepairRoute(
  context: RunRouteContext,
  runtime: RunRouteRuntime,
): Promise<boolean> {
  const { method, pathname, url, request, response, scope } = context;
  if (method === "GET" && pathname === "/runs/repairs") {
    const { limit = 100 } = parseRouteOperationInput("run.repair.list", url);
    const runs = (await listPersistedRuns(500)).filter((run) => runVisibleToScope(scope, run));
    json(response, 200, {
      repairs: listCampaignRepairTargets(runs).slice(0, limit).map(summarizeCampaignRepairTarget),
    });
    return true;
  }

  const repairGetMatch = matchPath(pathname, "/runs/:id/checks/:checkId/repair");
  if (method === "GET" && repairGetMatch) {
    const run = await loadScopedRun(repairGetMatch.id!, scope);
    const runs = (await listPersistedRuns(500)).filter((candidate) =>
      runVisibleToScope(scope, candidate),
    );
    const frozenRepair = listCampaignRepairTargets(runs).find(
      (candidate) =>
        candidate.source.runId === run.id && candidate.source.checkId === repairGetMatch.checkId,
    );
    const reconciliation = await currentCampaignRepairReconciliation(
      scope,
      run,
      repairGetMatch.checkId!,
    ).catch(() => undefined);
    const repair = buildCampaignRepairTarget(
      run,
      repairGetMatch.checkId!,
      frozenRepair?.lineage.priorAttempts ?? [],
      reconciliation,
    );
    if (!repair) throw new HttpError(404, `Failed check ${repairGetMatch.checkId} not found`);
    json(response, 200, { repair });
    return true;
  }

  const repairRetryMatch = matchPath(pathname, "/runs/:id/checks/:checkId/retry");
  if (method === "POST" && repairRetryMatch) {
    const run = await loadScopedRun(repairRetryMatch.id!, scope);
    await parseJsonBody(request);
    const sourceIntent = await requireScopedAppMapTestExecution(
      appMapTestExecutionSourceFromRun(run),
    );
    try {
      const reconciliation = await currentCampaignRepairReconciliation(
        scope,
        run,
        repairRetryMatch.checkId!,
      );
      const repair = buildCampaignRepairTarget(run, repairRetryMatch.checkId!, [], reconciliation);
      if (!repair) throw new HttpError(404, `Failed check ${repairRetryMatch.checkId} not found`);
      const repairInput = await scopedCampaignRepairInput({
        sourceIntent,
        repairInput: campaignCheckRepairInput(run, repairRetryMatch.checkId!, reconciliation),
        ...(reconciliation ? { reconciliation } : {}),
      });
      await assertCurrentBrowserExecutionProfile({ execution: repairInput, runtime });
      await assertEnqueueExecutionTargetRouteControl({
        scope,
        enqueue: repairInput,
        assertLocalTargetControl: runtime.assertTargetControl,
      });
      const authenticationHealth = await rejectBlockedClaimedBrowserJob({
        projectId: run.projectId ?? scope.projectId,
        targetId: browserJobTargetId(run),
        browserCaseProfile: repairInput.browserCaseProfile ?? run.browserCaseProfile,
        targetProfile: repairInput.targetProfile ?? run.targetProfile,
        parentAuthenticationHealth: run.authenticationHealth,
      });
      const job = runtime.enqueueJob({
        ...repairInput,
        ...(authenticationHealth ? { authenticationHealth } : {}),
      });
      recordAudit(scope, {
        action: "run.repair.retry",
        resource: repair.id,
        result: "allow",
      });
      json(response, 202, { repair, job });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(409, error instanceof Error ? error.message : String(error), {
        code: "CAMPAIGN_CHECK_REPAIR_UNAVAILABLE",
        recovery: "Inspect the repair target and propose a Test repair, or continue and report.",
      });
    }
    return true;
  }

  const repairProposalMatch = matchPath(pathname, "/runs/:id/checks/:checkId/proposals");
  if (method === "POST" && repairProposalMatch) {
    const repairUrl = new URL(request.url ?? pathname, "http://relay.local");
    const body = await parseJsonOperationInput(request, "run.repair.propose", repairUrl, {
      runId: repairProposalMatch.id!,
      checkId: repairProposalMatch.checkId!,
    });
    const requestedTargets = [
      { runId: repairProposalMatch.id!, checkId: repairProposalMatch.checkId! },
      ...(body.equivalentTargets ?? []),
    ];
    const targets: CampaignRepairTarget[] = [];
    for (const key of new Set(
      requestedTargets.map((target) => `${target.runId}\u0000${target.checkId}`),
    )) {
      const [runId, checkId] = key.split("\u0000") as [string, string];
      const sourceRun = await loadScopedRun(runId, scope);
      const repair = buildCampaignRepairTarget(sourceRun, checkId);
      if (!repair) throw new HttpError(404, `Failed check ${checkId} not found in run ${runId}`);
      targets.push(repair);
    }
    const primary = targets[0]!;
    if (!primary.source.appMapId) {
      throw new HttpError(409, "The failed check does not identify an App Map");
    }
    const operation = currentOperationContext();
    if (!operation) throw new HttpError(500, "Operation context is unavailable");
    const proposalId = `repair:${operation.requestId}`;
    try {
      const appMap = await applyRebasableAppMapMutation(
        scope,
        primary.source.appMapId,
        undefined,
        (map, context) =>
          submitAppMapProposal(
            map,
            campaignRepairProposal({
              map,
              targets,
              request: {
                ...body,
                runId: repairProposalMatch.id!,
                checkId: repairProposalMatch.checkId!,
              },
              proposalId,
              actorId: operation.actorId,
              at: context.at,
            }),
            context,
            { allowServerRepair: true },
          ),
      );
      recordAudit(scope, { action: "run.repair.propose", resource: proposalId, result: "allow" });
      json(response, 200, { repair: primary, appMap, proposalId });
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(409, error instanceof Error ? error.message : String(error), {
        code: "CAMPAIGN_REPAIR_PROPOSAL_UNAVAILABLE",
        recovery: "Reload the exact repair target and review its current document revision.",
      });
    }
    return true;
  }

  return false;
}
