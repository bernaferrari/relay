import http from "node:http";
import type { SourceRevision } from "@relay/protocol";
import type {
  AppMapCapturePolicy,
  AppMapCombineCellRuntimeProfile,
  AppMapCombineCellTargetBinding,
  AppMapCompiledTest,
  AppMapNativeCompanionCompile,
  CombineCampaign,
  RepeatCampaignExecutionIdentity,
} from "@relay/protocol";
import { executionTargetRefKey } from "@relay/protocol";
import {
  AppMapCombineWorldError,
  KeyedSerialQueue,
  combineCampaignCaseFromPreparedCell,
  combineProfileTargetExecutionCaseId,
  buildTargetProfiles,
  createCombineCampaign,
  currentOperationContext,
  overlayRequestedBrowserAccountOnTargetProfile,
  combineStartAdmissionLaneId,
  snapshotPlayerMap,
  listTargets,
  stagePreparedAppMapCombineCells,
  summarizeJob,
} from "@relay/core";
import { combineStartControlTargetIds } from "../app-map/app-map-test-run-prepare.js";
import { queuedAppMapTestTargetProfile } from "../app-map/app-map-test-target-profile.js";
import { HttpError, json, parseJsonBody } from "../http.js";
import { applyLaneToCombineStartOrThrow } from "../lane-run-route.js";
import type { JobRouteRuntime } from "../job-routes.js";
import {
  admitAndStageLocalCombineCampaign,
  localCampaignAdmissionRequestForActiveWorkItems,
  localCampaignAdmissionWorkItemsForCombine,
  type LocalCombineCampaignAdmission,
  type LocalCombineCampaignAdmissionRequest,
} from "../local-combine-campaign-admission.js";
import type { RequestContext } from "../security.js";
import { compensateCombineStartFailure } from "./combine-start-compensation.js";
import {
  resolveCombineStart,
  prepareCombineStart,
  type PreparedCombineStart,
} from "./combine-start-prepare.js";

export type CombineStartRequest = {
  appMapId?: string;
  expectedRevision?: number;
  testId?: string;
  combineId?: string;
  variableIds?: string[];
  selected?: Record<string, string[]>;
  selectedCellIds?: string[];
  cellRuntimeProfiles?: AppMapCombineCellRuntimeProfile[];
  /** Explicit local execution target for every selected Test × world cell. */
  cellTargetBindings?: AppMapCombineCellTargetBinding[];
  laneId?: string;
  profileTargets?: {
    profileId: string;
    targetProfileId?: string;
    engine?: "chromium" | "firefox" | "webkit";
    account?:
      | { kind: "fixture"; accountId: string; accountRevision: string; reference?: string }
      | { kind: "signed-out"; attested: true };
    target: {
      targetKind?: "device" | "browser";
      serial?: string;
      platform?: "android" | "ios" | "browser";
      browserTargetId?: string;
    };
  }[];
  /** Required whenever a Combine uses explicit per-cell target bindings. */
  localAdmission?: LocalCombineCampaignAdmissionRequest;
  strategy?: "zip" | "cartesian" | "pairwise";
  serial?: string;
  platform?: "android" | "ios";
  targetKind?: "device" | "browser";
  browserTargetId?: string;
  title?: string;
  seed?: number;
  variables?: Record<string, string>;
  projectId?: string;
  capture?: AppMapCapturePolicy;
  surfaceCapture?: { forceRecaptureScreenIds: string[] };
  executionMode?: "all" | "pilot";
  pilotCaseIndex?: number;
  pilotCase?: Record<string, string>;
  cell?: string;
  defaultTargetProfileId?: string;
  sourceRevision?: SourceRevision;
  repeatRecovery?: Omit<
    RepeatCampaignExecutionIdentity,
    "executionAppMapRevision" | "rootRecipeId" | "pilotJobId" | "selectedCaseIds"
  >;
};

export type CombineStartResult = {
  batch: {
    id: string;
    recipeId: string;
    composedRecipeId: string;
    title: string;
    worlds: string[];
    createdAt: number;
  };
  matrix: unknown;
  cells: unknown;
  jobs: ReturnType<typeof summarizeJob>[];
  selectedCellIds: string[];
  plan: AppMapCompiledTest;
  admission?: {
    preflight: LocalCombineCampaignAdmission["preflight"];
    targetPreflights: LocalCombineCampaignAdmission["targetPreflights"];
  };
  campaign?: CombineCampaign;
  nativeCompanion?: AppMapNativeCompanionCompile;
};

export type CombineStartRouteContext = {
  request: http.IncomingMessage;
  response: http.ServerResponse;
  scope: RequestContext;
  runtime: JobRouteRuntime;
};

/**
 * Start one saved or ad-hoc Combine only after all cells, local capacity, and
 * leases are durable and compensable. It lives apart from generic job routes
 * because its campaign record is a transaction boundary, not a single job.
 */
export async function handleCombineStartRoute(context: CombineStartRouteContext): Promise<void> {
  const body = (await parseJsonBody(context.request)) as CombineStartRequest;
  json(context.response, 202, await executeCombineStart(context.scope, context.runtime, body));
}

export async function executeCombineStart(
  scope: RequestContext,
  runtime: JobRouteRuntime,
  raw: CombineStartRequest,
): Promise<CombineStartResult> {
  const body = await applyLaneToCombineStartOrThrow(scope.projectId, raw);
  const combineId = body.combineId?.trim();
  const appMapId = body.appMapId?.trim();
  const repeatTestId = body.repeatRecovery?.testId.trim();
  const unsignedLaneId = combineStartAdmissionLaneId(body);
  if (repeatTestId && appMapId) {
    return combineStartLocks.run(`${scope.projectId}:${appMapId}:test:${repeatTestId}`, () =>
      executeCombineStartUnlocked(scope, runtime, body),
    );
  }
  if (combineId && appMapId) {
    const laneLock = unsignedLaneId ? `:lane:${unsignedLaneId}` : "";
    return combineStartLocks.run(
      `${scope.projectId}:${appMapId}:combine:${combineId}${laneLock}`,
      () => executeCombineStartUnlocked(scope, runtime, body),
    );
  }
  return executeCombineStartUnlocked(scope, runtime, body);
}

const combineStartLocks = new KeyedSerialQueue();

async function stageCombineStart(
  start: PreparedCombineStart,
  runtime: JobRouteRuntime,
): Promise<{
  admission?: LocalCombineCampaignAdmission;
  staged: ReturnType<typeof stagePreparedAppMapCombineCells>;
}> {
  const {
    map,
    scope,
    scopedCombine,
    targetId,
    requestedPlatform,
    targetKind,
    body,
    selectedToQueue,
    unsignedLaneId,
    invokedLaneId,
    authenticationHealth,
    isPilotRun,
    prepared,
  } = start;
  const observedTargetProfiles = buildTargetProfiles({
    devices: await runtime.listDevices().catch(() => []),
    targets: await listTargets(),
  });
  const stageCells = (acceptedAdmission?: LocalCombineCampaignAdmission) =>
    stagePreparedAppMapCombineCells({
      cells: selectedToQueue,
      playerMapSnapshot: snapshotPlayerMap(map),
      referenceReviewMode: scopedCombine.referenceReviewMode ?? "human",
      combineId: scopedCombine.id,
      title: body.title ?? scopedCombine.name,
      ...(targetId
        ? {
            targetId,
            platform: requestedPlatform,
            targetKind,
            browserTargetId: body.browserTargetId,
          }
        : {}),
      targetForCell: (cell) => cell.executionTarget,
      operationContextForCell: acceptedAdmission?.operationContextForCell,
      unsignedLaneId,
      ...(invokedLaneId ? { laneId: invokedLaneId } : {}),
      ...(authenticationHealth ? { authenticationHealth } : {}),
      queuedTargetProfile: (cell, executionTarget) => {
        const queued = queuedAppMapTestTargetProfile({
          runtimeTargetProfile: cell.selectedRuntimeTargetProfile,
          observedTargetProfile: observedTargetProfiles.find(
            (profile) =>
              profile.targetId === executionTarget.targetId &&
              profile.source === (executionTarget.kind === "local-browser" ? "browser" : "device"),
          ),
          target: {
            kind: executionTarget.kind === "local-browser" ? "browser" : "device",
            targetId: executionTarget.targetId,
            platform: executionTarget.platform,
          },
        });
        const profileTarget = body.profileTargets?.find(
          (item) =>
            (cell.executionCaseId ?? cell.cellId) ===
            combineProfileTargetExecutionCaseId(cell.cellId, item),
        );
        return overlayRequestedBrowserAccountOnTargetProfile(queued, profileTarget?.account);
      },
      projectId: scope.projectId,
      ownerId: currentOperationContext()!.actorId,
      sourceRevision: body.sourceRevision,
    });
  if (body.localAdmission) {
    const admissionRequest = isPilotRun
      ? localCampaignAdmissionRequestForActiveWorkItems({
          request: body.localAdmission,
          activeWorkItems: localCampaignAdmissionWorkItemsForCombine(selectedToQueue),
          knownWorkItems: localCampaignAdmissionWorkItemsForCombine(prepared.selectedCells),
        })
      : body.localAdmission;
    return admitAndStageLocalCombineCampaign({
      scope,
      cells: selectedToQueue,
      request: admissionRequest,
      runtime,
      stage: stageCells,
    });
  }
  const targetIds = combineStartControlTargetIds({
    ...(body.profileTargets ? { profileTargets: body.profileTargets } : {}),
    selectedCells: selectedToQueue,
    ...(targetId ? { fallbackTargetId: targetId } : {}),
  });
  if (!targetIds.length) throw new HttpError(400, "serial or browserTargetId is required");
  for (const selectedTargetId of targetIds)
    await runtime.assertTargetControl(scope, selectedTargetId);
  if (
    targetKind === "device" ||
    body.profileTargets?.some((item) => item.target.targetKind !== "browser")
  ) {
    try {
      await runtime.listDevices();
    } catch (error) {
      throw new HttpError(503, "Relay cannot verify the selected device", {
        code: "TARGET_DISCOVERY_UNAVAILABLE",
        targetId,
        detail: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { staged: stageCells() };
}

function campaignForStart(
  start: PreparedCombineStart,
  staged: ReturnType<typeof stagePreparedAppMapCombineCells>,
  admission?: LocalCombineCampaignAdmission,
) {
  const {
    body,
    map,
    scope,
    scopedCombine,
    selectedToQueue,
    prepared,
    isPilotRun,
    invokedLaneId,
    unsignedLaneId,
  } = start;
  const jobByCell = new Map(
    staged.jobs.map((job, index) => [
      selectedToQueue[index]?.executionCaseId ?? selectedToQueue[index]?.cellId,
      job,
    ]),
  );
  const cases = prepared.cells.map((cell, index) => {
    const executionId = cell.executionCaseId ?? cell.cellId;
    const job = jobByCell.get(executionId);
    const isPilot =
      isPilotRun &&
      executionId === (selectedToQueue[0]?.executionCaseId ?? selectedToQueue[0]?.cellId);
    const profileTarget = body.profileTargets?.find(
      (item) => executionId === combineProfileTargetExecutionCaseId(cell.cellId, item),
    );
    return {
      ...combineCampaignCaseFromPreparedCell(cell, {
        index,
        phase: isPilot ? "pilot" : "coverage",
        status: job ? "queued" : "pending",
        jobId: job?.id,
      }),
      ...(profileTarget?.account ? { account: structuredClone(profileTarget.account) } : {}),
      ...(profileTarget?.engine ? { engine: profileTarget.engine } : {}),
    };
  });
  const at = Date.now();
  if (body.repeatRecovery && (!isPilotRun || staged.jobs.length !== 1)) {
    throw new HttpError(409, "Repeat recovery identity requires exactly one pilot job");
  }
  const repeat = body.repeatRecovery
    ? {
        ...structuredClone(body.repeatRecovery),
        executionAppMapRevision: map.revision,
        rootRecipeId: selectedToQueue[0]!.plan.rootRecipeId,
        pilotJobId: staged.jobs[0]!.id,
        selectedCaseIds: prepared.selectedCells.map((cell) => cell.executionCaseId ?? cell.cellId),
      }
    : undefined;
  return {
    schemaVersion: 1 as const,
    id: staged.batchId,
    projectId: scope.projectId,
    ownerId: currentOperationContext()!.actorId,
    appMapId: map.id,
    combineId: scopedCombine.id,
    sourceRevision: map.revision,
    latestRevision: map.revision,
    ...(new Set(prepared.cells.map((cell) => executionTargetRefKey(cell.executionTarget))).size ===
    1
      ? {
          target:
            prepared.cells[0]!.executionTarget.kind === "local-browser"
              ? {
                  kind: "browser" as const,
                  id: prepared.cells[0]!.executionTarget.targetId,
                  platform: "browser" as const,
                }
              : {
                  kind: "device" as const,
                  id: prepared.cells[0]!.executionTarget.targetId,
                  platform: prepared.cells[0]!.executionTarget.platform,
                },
        }
      : {}),
    status: isPilotRun ? ("pilot-running" as const) : ("running" as const),
    createdAt: at,
    updatedAt: at,
    cases,
    lineage: [
      {
        kind: "created" as const,
        at,
        appMapRevision: map.revision,
        actorId: currentOperationContext()!.actorId,
      },
    ],
    execution: {
      referenceReviewMode: scopedCombine.referenceReviewMode ?? "human",
      selected: body.selected ?? scopedCombine.selected,
      selectedCellIds: isPilotRun
        ? prepared.selectedCellIds
        : selectedToQueue.map((cell) => cell.cellId),
      ...(body.profileTargets?.length
        ? {
            selectedExecutionCaseIds: isPilotRun
              ? prepared.selectedCells.map((cell) => cell.executionCaseId ?? cell.cellId)
              : selectedToQueue.map((cell) => cell.executionCaseId ?? cell.cellId),
          }
        : {}),
      strategy: body.strategy ?? scopedCombine.strategy,
      seed: prepared.matrix.seed,
      title: body.title?.trim() || scopedCombine.name,
      ...(invokedLaneId ? { laneId: invokedLaneId } : {}),
      ...(unsignedLaneId ? { unsignedLaneId } : {}),
      ...(repeat ? { repeat } : {}),
      ...(admission
        ? {
            localAdmission: {
              request: structuredClone(body.localAdmission!),
              preflight: structuredClone(admission.preflight),
              targetPreflights: structuredClone(admission.targetPreflights),
              targets: structuredClone(admission.targets),
            },
          }
        : {}),
    },
  };
}

async function executeCombineStartUnlocked(
  scope: RequestContext,
  runtime: JobRouteRuntime,
  body: CombineStartRequest,
): Promise<CombineStartResult> {
  const start = await resolveCombineStart(scope, body);
  const { map, targetId, requestedPlatform, scopedCombine } = start;
  let staged: ReturnType<typeof stagePreparedAppMapCombineCells> | undefined;
  let admission: LocalCombineCampaignAdmission | undefined;
  let persistedCampaignId: string | undefined;
  try {
    const plan = await prepareCombineStart(start);
    const { prepared, selectedToQueue } = plan;
    ({ staged, admission } = await stageCombineStart(plan, runtime));
    const campaign = start.persistCampaign ? campaignForStart(plan, staged, admission) : undefined;
    if (campaign) {
      await createCombineCampaign(campaign);
      persistedCampaignId = campaign.id;
    }
    const acceptedAdmission = admission;
    // A lease claim becomes durable only after every queued job is visible
    // and still held behind the scheduler stage. The following dispatch is
    // a no-throw transfer of that already validated batch.
    await acceptedAdmission?.commit();
    staged.activate();
    await acceptedAdmission?.finalize();
    admission = undefined;
    const queued = { batchId: staged.batchId, jobs: staged.dispatch() };
    staged = undefined;
    // From this point the campaign owns normal job cancellation/finalization
    // rather than this admission transaction's compensation path.
    persistedCampaignId = undefined;
    return {
      batch: {
        id: queued.batchId,
        recipeId: selectedToQueue[0]!.recipeSnapshot.id,
        composedRecipeId: selectedToQueue[0]!.recipeSnapshot.id,
        title: body.title ?? scopedCombine.name,
        worlds: prepared.cells.map((cell) => cell.worldLabel),
        createdAt: Date.now(),
      },
      matrix: prepared.matrix,
      cells: prepared.cellStates,
      jobs: queued.jobs.map((job) => summarizeJob(job)),
      selectedCellIds: selectedToQueue.map((cell) => cell.cellId),
      plan: selectedToQueue[0]!.plan,
      ...(selectedToQueue[0]!.nativeCompanion
        ? { nativeCompanion: selectedToQueue[0]!.nativeCompanion }
        : {}),
      ...(acceptedAdmission
        ? {
            admission: {
              preflight: acceptedAdmission.preflight,
              targetPreflights: acceptedAdmission.targetPreflights,
            },
          }
        : {}),
      ...(campaign ? { campaign } : {}),
    };
  } catch (error) {
    return await compensateCombineStartFailure({
      error:
        error instanceof AppMapCombineWorldError
          ? new HttpError(409, error.message, { code: error.code })
          : error,
      scope,
      map,
      targetId,
      requestedPlatform,
      staged,
      admission,
      persistedCampaignId,
    });
  }
}
