import type { BrowserAuthenticationHealth } from "@relay/protocol";
import {
  activeReviewedDocumentOriginsForAppMap,
  applyFullSurfaceDestinationBindings,
  combineProfileTargetExecutionCaseId,
  savedAppMapTargetProfileIdsForTarget,
  inheritSavedRuntimeProfileId,
  unrecordedPreparedCombineReason,
  currentOperationContext,
  findActiveCombineCampaignForCombine,
  findActiveRepeatCampaigns,
  accountFixtureIdsFromListed,
  attachBrowserAuthenticationHealth,
  bindRequestedBrowserIdentity,
  combineStartAdmissionLaneId,
  listBrowserAuthenticationFixtures,
  planAccountStartBlocker,
  accountReloginFindingsReport,
  persistAccountReloginPlanResult,
  prepareAppMapCombineCells,
  preparedCellsFixtureStartBlocker,
  mutatingShareStartBlocker,
  combineCellShareAccountId,
  queueablePreparedCombineCells,
  readAppMap,
} from "@relay/core";
import {
  assertPreparedCombineCells,
  requireSingleTestUseAppMapTestRun,
} from "../app-map/app-map-combine-runtime-contract.js";
import { savedBrowserIdentityForProfile } from "../app-map/app-map-test-run-prepare.js";
import { HttpError } from "../http.js";
import type { RequestContext } from "../security.js";
import { ephemeralCombineFromTest } from "./combine-start-ad-hoc.js";
import { assertCombineInputDataSets, freezeCombineRunInputs } from "./combine-run-inputs.js";
import type { CombineStartRequest } from "./combine-start-route.js";

export function rejectActiveRepeat(active?: { id: string } | null) {
  if (active) {
    throw new HttpError(409, "This Repeat already has unfinished work", {
      code: "ACTIVE_REPEAT_EXISTS",
      repeatId: active.id,
      recovery:
        "Return to the Test to inspect, continue, or stop the existing Repeat before starting another pilot.",
    });
  }
}

export async function resolveCombineStart(scope: RequestContext, body: CombineStartRequest) {
  if (!body.appMapId?.trim()) {
    throw new HttpError(400, "appMapId is required");
  }
  if (!body.testId?.trim() && !body.combineId?.trim()) {
    throw new HttpError(400, "combineId or testId is required");
  }
  if (!scope.localTrusted) {
    throw new HttpError(403, "Option matrix jobs require a project-owned store");
  }
  if (body.cellTargetBindings !== undefined && !Array.isArray(body.cellTargetBindings)) {
    throw new HttpError(400, "cellTargetBindings must be an array");
  }
  const hasExplicitCellTargets = body.cellTargetBindings !== undefined;
  const targetId = body.browserTargetId ?? body.serial;
  if (!targetId && !hasExplicitCellTargets && !body.profileTargets?.length) {
    throw new HttpError(400, "serial or browserTargetId is required");
  }
  const loaded = await readAppMap(scope.projectId, body.appMapId.trim());
  if (!loaded) throw new HttpError(404, `App Map ${body.appMapId} not found`);
  if (body.expectedRevision !== undefined && loaded.revision !== body.expectedRevision) {
    throw new HttpError(409, "The Test changed since this Run was prepared", {
      code: "TEST_REVISION_CONFLICT",
      recovery: "Reload the Test, review the saved changes, then start this Run again.",
    });
  }
  const combine = body.combineId?.trim() ? loaded.combines?.[body.combineId.trim()] : undefined;
  if (body.combineId?.trim() && !combine) {
    throw new HttpError(404, `Combination ${body.combineId} not found`);
  }
  if (body.repeatRecovery) {
    const activeRepeats = await findActiveRepeatCampaigns(
      scope.projectId,
      loaded.id,
      body.repeatRecovery.testId,
    );
    rejectActiveRepeat(activeRepeats[0]);
  }
  const unsignedLaneId = combineStartAdmissionLaneId(body);
  const invokedLaneId = body.laneId?.trim() || undefined;
  if (combine) {
    const active = await findActiveCombineCampaignForCombine(
      scope.projectId,
      loaded.id,
      combine.id,
      unsignedLaneId,
    );
    rejectActiveRepeat(active);
  }
  const runTestOnce =
    Boolean(body.testId?.trim()) &&
    !combine &&
    !body.variableIds?.length &&
    !body.profileTargets?.length;
  if (runTestOnce) {
    requireSingleTestUseAppMapTestRun(body.appMapId.trim(), body.testId!.trim());
  }
  const targetKind = body.targetKind ?? (body.browserTargetId ? "browser" : "device");
  const requestedPlatform = body.browserTargetId ? ("browser" as const) : body.platform;
  if (
    !hasExplicitCellTargets &&
    !body.profileTargets?.length &&
    targetKind === "device" &&
    !requestedPlatform
  ) {
    throw new HttpError(400, "platform is required so Relay can bind each cell before discovery.");
  }
  const scopedCombine = combine
    ? body.capture
      ? {
          ...combine,
          captures: Object.fromEntries(combine.testIds.map((id) => [id, body.capture!])),
        }
      : combine
    : ephemeralCombineFromTest({
        mapId: loaded.id,
        organizationId: loaded.organizationId,
        projectId: loaded.projectId,
        testId: body.testId!.trim(),
        variableIds: body.variableIds ?? Object.keys(body.selected ?? {}),
        selected: body.selected,
        strategy: body.strategy,
        capture: body.capture,
        cellRuntimeProfiles: body.cellRuntimeProfiles,
      });
  const forceRecaptureScreenIds = body.surfaceCapture?.forceRecaptureScreenIds ?? [];
  const map = applyFullSurfaceDestinationBindings(
    loaded,
    scopedCombine.testIds,
    forceRecaptureScreenIds,
  );
  return {
    scope,
    body,
    map,
    scopedCombine,
    unsignedLaneId,
    invokedLaneId,
    targetId,
    targetKind,
    requestedPlatform,
    hasExplicitCellTargets,
    forceRecaptureScreenIds,
    persistCampaign: Boolean(combine || body.profileTargets?.length),
  };
}

type ResolvedStart = Awaited<ReturnType<typeof resolveCombineStart>>;
type ProfileTarget = NonNullable<CombineStartRequest["profileTargets"]>[number];

async function rejectBlockedAccount(
  start: ResolvedStart,
  detail: string,
  targetProfileId: string,
  targetId: string,
  platform: "android" | "ios" | "browser" | undefined,
  account?: ProfileTarget["account"],
): Promise<never> {
  const { scope, map, scopedCombine } = start;
  const persisted = await persistAccountReloginPlanResult({
    projectId: scope.projectId,
    ownerId: currentOperationContext()?.actorId,
    appMapId: map.id,
    combineId: scopedCombine.id,
    appMapRevision: map.revision,
    testIds: scopedCombine.testIds,
    targetProfileId,
    detail,
    ...(account ? { account } : {}),
    target:
      platform === "ios" || platform === "android"
        ? { kind: "device", id: targetId, platform }
        : { kind: "browser", id: targetId, platform: "browser" },
  }).catch(() => undefined);
  throw new HttpError(409, detail, {
    code: "ACCOUNT_NEEDS_RELOGIN",
    recovery: "Open Sign-ins, complete OAuth, then Refresh.",
    findings: persisted?.findings ?? accountReloginFindingsReport({ detail }),
    ...(persisted ? { batchId: persisted.batchId } : {}),
  });
}

async function prepareProfile(
  start: ResolvedStart,
  prepareInput: Parameters<typeof prepareAppMapCombineCells>[0],
  profileTarget: ProfileTarget,
  fixtureHealthByReference: Map<string, BrowserAuthenticationHealth>,
) {
  const { map, scope } = start;
  const target = profileTarget.target;
  const profileTargetId = target.browserTargetId ?? target.serial;
  if (!profileTargetId) throw new HttpError(400, "Each profile target needs an id");
  const runtimeProfileIds = savedAppMapTargetProfileIdsForTarget(map, {
    targetId: profileTargetId,
    platform: target.platform ?? "browser",
  });
  const targetProfileId = inheritSavedRuntimeProfileId({
    savedIds: runtimeProfileIds,
    platform: target.platform ?? "browser",
    targetId: profileTargetId,
    explicitProfileId: profileTarget.targetProfileId,
  });
  if (!targetProfileId) {
    throw new HttpError(
      409,
      `Environment profile ${profileTarget.profileId} has no unique saved runtime profile for ${profileTargetId}.`,
      {
        code: "APP_MAP_COMBINE_RUNTIME_PROFILE_REQUIRED",
        targetProfileIds: runtimeProfileIds,
        recovery: "Capture or explicitly bind one saved runtime profile for this target.",
      },
    );
  }
  if (profileTarget.account || profileTarget.engine) {
    const saved = savedBrowserIdentityForProfile(
      map,
      targetProfileId,
      profileTarget.profileId,
      profileTarget.targetProfileId,
    );
    const listed = await listBrowserAuthenticationFixtures({
      projectId: scope.projectId,
      targetId: profileTargetId,
    });
    const bound = bindRequestedBrowserIdentity({
      requested: {
        ...(profileTarget.engine ? { engine: profileTarget.engine } : {}),
        ...(profileTarget.account ? { account: profileTarget.account } : {}),
      },
      saved,
      platform:
        target.platform ??
        (target.browserTargetId || profileTarget.engine || profileTarget.account
          ? "browser"
          : saved.platform),
      accountFixtureIds: accountFixtureIdsFromListed(listed),
      listedFixtures: listed,
      listedFixtureAuthority: true,
    });
    if (bound.status === "blocked") {
      throw new HttpError(409, bound.reason, {
        code: "REQUESTED_ACCOUNT_MISMATCH",
        recovery:
          "Use the exact saved account fixture revision, or capture a matching runtime profile before running.",
      });
    }
    const attached = await attachBrowserAuthenticationHealth(listed);
    for (const fixture of attached) {
      fixtureHealthByReference.set(fixture.reference, fixture.health);
    }
    const claimedReference =
      (profileTarget.account?.kind === "fixture" ? profileTarget.account.reference : undefined) ??
      saved.authenticationFixtureId;
    const accountBlocker = planAccountStartBlocker({
      account: profileTarget.account,
      savedFixtureReference: saved.authenticationFixtureId,
      fixtures: attached,
      readyCount: attached.filter(
        (fixture) => fixture.reference === claimedReference && fixture.health.status === "ready",
      ).length,
    });
    if (accountBlocker) {
      await rejectBlockedAccount(
        start,
        accountBlocker,
        profileTarget.profileId,
        profileTargetId,
        target.platform,
        profileTarget.account,
      );
    }
  }
  const result = await prepareAppMapCombineCells({
    ...prepareInput,
    cellRuntimeProfiles: prepareInput.cellRuntimeProfiles?.map((profile) => ({
      ...profile,
      targetProfileId,
    })),
    defaultTargetProfileId: targetProfileId,
    target: {
      targetId: profileTargetId,
      platform: target.platform ?? "browser",
    },
  });

  return { result, profileTarget };
}

async function prepareStartCells(
  start: ResolvedStart,
  fixtureHealth: Map<string, BrowserAuthenticationHealth>,
) {
  const {
    scope,
    map,
    scopedCombine,
    body,
    targetId,
    requestedPlatform,
    forceRecaptureScreenIds,
    invokedLaneId,
  } = start;
  await assertCombineInputDataSets(scope.projectId, map, scopedCombine, body);
  const reviewedDocumentOrigins = await activeReviewedDocumentOriginsForAppMap(map);
  const prepareInput = {
    map,
    combine: scopedCombine,
    selected: body.selected ?? scopedCombine.selected,
    strategy: body.strategy ?? scopedCombine.strategy,
    seed: body.seed,
    cellRuntimeProfiles: body.cellRuntimeProfiles ?? scopedCombine.cellRuntimeProfiles,
    cellTargetBindings: body.cellTargetBindings,
    selectedCellIds: body.selectedCellIds,
    cell: body.cell,
    defaultTargetProfileId: body.defaultTargetProfileId,
    readAppMap: (id: string) => readAppMap(scope.projectId, id),
    ...(targetId && !body.profileTargets?.length
      ? {
          target: {
            targetId,
            platform: requestedPlatform ?? "browser",
          },
        }
      : {}),
    compileOptions: {
      reviewedDocumentOrigins,
      ...(forceRecaptureScreenIds.length
        ? { forceRecaptureSurfaceScreenIds: forceRecaptureScreenIds }
        : {}),
    },
    ...(invokedLaneId ? { laneId: invokedLaneId } : {}),
  };

  if (!body.profileTargets?.length) return prepareAppMapCombineCells(prepareInput);
  const groups = await Promise.all(
    body.profileTargets.map((profile) =>
      prepareProfile(start, prepareInput, profile, fixtureHealth),
    ),
  );
  const first = groups[0]!.result;
  const cells = groups.flatMap(({ result, profileTarget }) =>
    result.cells.map((cell) => ({
      ...cell,
      executionCaseId: combineProfileTargetExecutionCaseId(cell.cellId, profileTarget),
    })),
  );
  const selectedIds = new Set(
    groups.flatMap(({ result, profileTarget }) =>
      result.selectedCells.map((cell) =>
        combineProfileTargetExecutionCaseId(cell.cellId, profileTarget),
      ),
    ),
  );
  const selectedCells = cells.filter((cell) => selectedIds.has(cell.executionCaseId));
  return {
    ...first,
    cells,
    selectedCells,
    selectedCellIds: selectedCells.map((cell) => cell.cellId),
    cellStates: groups.flatMap(({ result }) => result.cellStates),
  };
}

export async function prepareCombineStart(start: ResolvedStart) {
  const { scope, map, scopedCombine, body, hasExplicitCellTargets } = start;
  const fixtureHealthByReference = new Map<string, BrowserAuthenticationHealth>();
  const prepared = assertPreparedCombineCells(
    await prepareStartCells(start, fixtureHealthByReference),
  );
  let selectedCells = prepared.selectedCells;
  if (body.pilotCase) {
    const expectedIds = scopedCombine.variableIds;
    const actualIds = Object.keys(body.pilotCase);
    if (
      actualIds.length !== expectedIds.length ||
      actualIds.some((id) => !expectedIds.includes(id))
    ) {
      throw new HttpError(409, "The specified pilot does not name every Repeat dimension", {
        code: "REPEAT_PILOT_CASE_INVALID",
      });
    }
    const pilot = selectedCells.find((cell) =>
      expectedIds.every((id) => cell.values[id] === body.pilotCase![id]),
    );
    if (!pilot) {
      throw new HttpError(409, "The specified pilot is not in the selected Repeat scope", {
        code: "REPEAT_PILOT_CASE_NOT_SELECTED",
      });
    }
    selectedCells = [pilot, ...selectedCells.filter((cell) => cell.cellId !== pilot.cellId)];
  }
  const namedCells = Boolean(body.cell?.trim()) || Boolean(body.selectedCellIds?.length);
  await freezeCombineRunInputs({
    projectId: scope.projectId,
    cells: prepared.selectedCells,
    variables: body.variables,
    seed: prepared.matrix.seed,
  });
  const isPilotRun = body.executionMode !== "all" && !namedCells;

  const candidates = isPilotRun ? selectedCells.slice(0, 1) : selectedCells;
  const selectedToQueue = queueablePreparedCombineCells(candidates);
  if (!selectedToQueue.length) {
    const reason = candidates.map((cell) => unrecordedPreparedCombineReason(cell)).find(Boolean);
    throw new HttpError(
      reason ? 409 : 400,
      reason ?? "No selected Combine cells to queue",
      reason ? { code: "UNSUPPORTED_PLATFORM" } : {},
    );
  }
  const cellAccountBlocker = await preparedCellsFixtureStartBlocker({
    projectId: scope.projectId,
    cells: selectedToQueue,
  });
  if (cellAccountBlocker) {
    const blocked =
      selectedToQueue.find((cell) =>
        cell.selectedRuntimeTargetProfile.browserCaseProfile?.authenticationFixtureId?.trim(),
      ) ?? selectedToQueue[0]!;
    await rejectBlockedAccount(
      start,
      cellAccountBlocker,
      blocked.targetProfileId,
      blocked.executionTarget.targetId,
      blocked.executionTarget.platform,
    );
  }
  const accountVariableId = Object.values(map.variables).find(
    (variable) => variable.kind === "account",
  )?.id;
  const sharingBlocker = mutatingShareStartBlocker(
    map,
    selectedToQueue.map((cell) => {
      const accountId = combineCellShareAccountId({
        values: cell.values,
        accountVariableId,
        authenticationFixtureId:
          cell.selectedRuntimeTargetProfile.browserCaseProfile?.authenticationFixtureId,
      });
      return {
        testId: cell.testId,
        ...(accountId ? { accountId } : {}),
      };
    }),
  );
  if (sharingBlocker) {
    throw new HttpError(409, sharingBlocker, { code: "unsafe-starting-state" });
  }
  if (hasExplicitCellTargets && !body.localAdmission) {
    throw new HttpError(
      409,
      "Per-cell Combine target bindings require a local deadline admission request.",
      {
        code: "LOCAL_COMBINE_ADMISSION_REQUIRED",
        recovery:
          "Provide localAdmission with a current observed p50 or p95 duration and deadline. Relay will not queue multi-target work on assumed capacity.",
      },
    );
  }
  const requestedFixture = body.profileTargets
    ?.map((target) => (target.account?.kind === "fixture" ? target.account.reference : undefined))
    .find((reference): reference is string => Boolean(reference));
  const authenticationHealth = requestedFixture
    ? fixtureHealthByReference.get(requestedFixture)
    : undefined;

  return { ...start, prepared, selectedToQueue, isPilotRun, authenticationHealth };
}

export type PreparedCombineStart = Awaited<ReturnType<typeof prepareCombineStart>>;
