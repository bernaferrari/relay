import { RunFailure, type RunFailureKind } from "../run/run-failure.js";
import { unknownErrorText } from "../unknown-text.js";
import type { Device } from "../device/device.js";
import {
  armCompensatingCleanup,
  disarmCompensatingCleanup,
  getExecutingJobId,
  runWithCancellationShield,
} from "../execution/control.js";
import { now } from "../collaboration/events.js";
import {
  runCampaignCleanup,
  prohibitsCleanup,
  type CleanupOutcome,
  type CampaignExecution,
} from "./recipe-runner-campaign-cleanup.js";
import type { RecipeStep } from "@relay/protocol";
import type { RecipeStepContext } from "./recipe-runner-context.js";
import {
  type RecipeRuntimeState,
  markNavigationUnknown,
  proveNavigationDestination,
} from "./recipe-runner-context.js";
import {
  blockUnprovenCampaignMutation,
  captureCampaignFailureEvidence,
  captureCampaignRecoveryIntervention,
  independentlySourceProvenLeafRecipe,
  isCampaignPrerequisiteError,
  retainFailedCampaignPrerequisite,
} from "./recipe-runner-campaign-support.js";
import { isCancel } from "./recipe-runner-support.js";
import { RecipeAssertionError } from "./recipe-wait-policy.js";
import { isTargetUnavailableError } from "../target/target-unavailable.js";
import {
  coverageOutcomesFromArtifacts,
  describeCoverageStepReasons,
} from "./coverage-step-outcome.js";

function coverageResultFields(ctx: RecipeStepContext, coverageArtifactStart: number) {
  const coverageOutcomes = coverageOutcomesFromArtifacts(
    ctx.job?.artifacts.slice(coverageArtifactStart) ?? [],
  );
  if (coverageOutcomes.length === 0) return {};
  return {
    coverageOutcomes,
    coverageNote: describeCoverageStepReasons(coverageOutcomes),
  };
}

type CheckRun = CampaignExecution & {
  runtime: RecipeRuntimeState;
  groups: NonNullable<RecipeRuntimeState["campaignRecoveryGroups"]>;
  transitionProofs: NonNullable<RecipeRuntimeState["campaignTransitionProofs"]>;
};

function blockCheck(
  { ctx, check, startedAt }: CheckRun,
  dependencyReason: string,
  connectionId?: string,
) {
  const finishedAt = now();
  ctx.job?.artifacts.push({
    kind: "campaign-check-result",
    capturedAt: finishedAt,
    data: {
      ...check,
      status: "blocked",
      error: `Blocked: ${dependencyReason}`,
      dependencyReason,
      ...(connectionId ? { dependencyTransitionId: connectionId } : {}),
      startedAt,
      finishedAt,
    },
  });
  ctx.log(
    `check blocked: ${check.title} — ${connectionId ? `transition ${connectionId} circuit is open` : dependencyReason}`,
  );
}

function deferCheck(
  { runtime, check, ctx, startedAt }: CheckRun,
  message: string,
  deferredAt: number,
  details: {
    dependencyTransitionId?: string;
    primaryError?: string;
    cleanupError?: string;
    failureKind?: RunFailureKind;
  },
) {
  (runtime.deferredCampaignChecks ??= []).push({
    check: structuredClone(check),
    error: message,
    ...(details.failureKind ? { failureKind: details.failureKind } : {}),
    startedAt,
    deferredAt,
  });
  ctx.job?.artifacts.push({
    kind: "campaign-check-deferred",
    capturedAt: deferredAt,
    data: { ...check, status: "deferred", error: message, ...details },
  });
  ctx.log(`check deferred: ${check.title} — ${message}`);
}

async function openCircuit(
  { device, check, ctx, transitionProofs, groups }: CheckRun,
  connectionId: string,
  reason: string,
  at: number,
  suppressed = false,
) {
  await captureCampaignRecoveryIntervention(device, check, ctx, connectionId, reason);
  transitionProofs[connectionId] = { status: "open", checkId: check.id, updatedAt: at, reason };
  if (check.recovery) groups[check.recovery.groupId] = { status: "blocked", reason };
  ctx.job?.artifacts.push({
    kind: "campaign-transition-circuit",
    capturedAt: at,
    data: {
      schemaVersion: 1,
      connectionId,
      checkId: check.id,
      status: "open",
      reason,
      openedAt: at,
      ...(suppressed ? { recoverySuppressed: true } : {}),
    },
  });
}

type CheckPath = "primary" | "recovery" | "blocked" | "deferred";

async function selectCheckPath(run: CheckRun): Promise<CheckPath> {
  const { ctx, check, device, startedAt, runtime, groups, transitionProofs } = run;
  const { recovery, transitionDependencies = [] } = check;
  const open = transitionDependencies.find(
    (d) => transitionProofs[d.connectionId]?.status === "open",
  );
  if (open) {
    blockCheck(
      run,
      transitionProofs[open.connectionId]?.reason ?? "Shared transition confirmation failed.",
      open.connectionId,
    );
    return "blocked";
  }
  const group = recovery ? groups[recovery.groupId] : undefined;
  if (group?.status === "blocked") {
    blockCheck(run, group.reason ?? "Shared origin recovery failed.");
    return "blocked";
  }
  const transitionToConfirm = transitionDependencies.find(
    (dependency) => transitionProofs[dependency.connectionId]?.status === "needs-confirmation",
  );
  const ancestorNeedingConfirmation = transitionDependencies
    .slice(0, -1)
    .find(
      (dependency) => transitionProofs[dependency.connectionId]?.status === "needs-confirmation",
    );
  const cursor = runtime.navigationCursor;
  const cursorMismatch =
    cursor?.status === "proven" &&
    check.warmSourceScreenId !== undefined &&
    cursor.screenId !== check.warmSourceScreenId;
  const cursorUnproven = cursor !== undefined && cursor.status !== "proven";
  // A source-confirming leaf may repair an unknown in-app cursor, but it can
  // never cross an external handoff. The runner has no proof that the frozen
  // in-app source recipe even owns the foreground application in that state.
  const cursorIsExternalHandoff = cursor?.status === "external-handoff";
  const canonicalLeafIsSafe = independentlySourceProvenLeafRecipe(check, ctx);
  if ((cursorUnproven || cursorMismatch) && (!canonicalLeafIsSafe || cursorIsExternalHandoff)) {
    const expected =
      check.warmSourceScreenId ?? transitionDependencies[0]?.originScreenId ?? "an authored origin";
    const observed =
      cursor?.status === "proven"
        ? cursor.screenId
        : cursor?.status === "external-handoff"
          ? `external handoff (${cursor.foregroundApp})`
          : cursor?.status === "unknown"
            ? `unknown (${cursor.reason})`
            : "unproven";
    await blockUnprovenCampaignMutation(
      device,
      check,
      ctx,
      startedAt,
      `Expected ${expected}; runtime cursor is ${observed}. No frozen independently source-proven canonical leaf edge is available.`,
    );
  }

  const useCanonicalRecovery = Boolean(
    recovery &&
    canonicalLeafIsSafe &&
    ((!ancestorNeedingConfirmation && (cursor?.status === "unknown" || cursorMismatch)) ||
      (recovery.transitionId && transitionToConfirm?.connectionId === recovery.transitionId)),
  );
  if (ancestorNeedingConfirmation && !useCanonicalRecovery) {
    const dependencyTransitionId = ancestorNeedingConfirmation.connectionId;
    deferCheck(
      run,
      `Parent transition ${dependencyTransitionId} still needs confirmation.`,
      now(),
      { dependencyTransitionId },
    );
    return "deferred";
  }
  if (!recovery || !useCanonicalRecovery) return "primary";
  if (recovery.mode === "warm-transition") return "recovery";
  const transitionId =
    transitionToConfirm?.connectionId ?? recovery.transitionId ?? recovery.groupId;
  const reason =
    transitionProofs[transitionId]?.reason ??
    "The transition origin is unproven and only a cold recovery is available.";
  await openCircuit(run, transitionId, reason, now(), true);
  blockCheck(run, reason, transitionId);
  return "blocked";
}

function recordTargetUnavailable(
  { ctx, check, startedAt }: CheckRun,
  error: unknown,
  phase: "primary" | "cleanup",
  primaryError?: unknown,
): never {
  const capturedAt = now();
  const message = unknownErrorText(error);
  ctx.job?.artifacts.push({
    kind: "target-transport-failure",
    capturedAt,
    data: {
      schemaVersion: 1,
      checkId: check.id,
      checkTitle: check.title,
      phase,
      status: "target-unavailable",
      error: message,
      stoppedMutations: true,
    },
  });
  ctx.job?.artifacts.push({
    kind: "campaign-check-result",
    capturedAt,
    data: {
      ...check,
      status: "interrupted",
      error: message,
      interruption: "target-unavailable",
      phase,
      ...(phase === "cleanup" && primaryError
        ? {
            primaryError: unknownErrorText(primaryError),
          }
        : {}),
      startedAt,
      finishedAt: capturedAt,
    },
  });
  ctx.log(`target unavailable: ${check.title} — stopping the run without further device actions`);

  finalizeDeferredCampaignChecks(ctx);
  throw error;
}

async function recordCancellation(
  run: CheckRun,
  primaryError: unknown,
  cleanup: CleanupOutcome,
): Promise<never> {
  const { device, check, ctx, startedAt, cancellationCleanupJobId } = run;
  const cleanupError = cleanup.error;
  const finishedAt = now();
  if (cleanup.status !== "passed") {
    markNavigationUnknown(
      ctx,
      cleanupError
        ? `Cancelled primary; cleanup failed: ${unknownErrorText(cleanupError)}`
        : `Cancelled primary; cleanup ${check.cleanup ? "did not prove its terminal" : "was not configured"}.`,
    );
  }
  if (cleanupError) {
    await runWithCancellationShield(cancellationCleanupJobId, () =>
      captureCampaignFailureEvidence(
        device,
        check,
        ctx,
        startedAt,
        `Cancelled primary; cleanup failed: ${unknownErrorText(cleanupError)}`,
        "cleanup",
      ),
    );
  }
  ctx.job?.artifacts.push({
    kind: "campaign-check-result",
    capturedAt: finishedAt,
    data: {
      ...check,
      status: "cancelled",
      primaryError: unknownErrorText(primaryError),
      ...(cleanupError
        ? {
            cleanupError: unknownErrorText(cleanupError),
          }
        : {}),
      cleanupStatus: cleanup.status,
      startedAt,
      finishedAt,
    },
  });

  throw primaryError;
}

function passCheck(
  run: CheckRun,
  path: CheckPath,
  cleanup: CleanupOutcome,
  coverageArtifactStart: number,
) {
  const { ctx, check, groups, transitionProofs, startedAt } = run;
  const { recovery, transitionDependencies = [] } = check;
  const finishedAt = now();
  if (recovery) groups[recovery.groupId] = { status: "healthy" };
  // A canonical recovery executes one independently compiled edge. It may
  // prove that edge, but it cannot retroactively prove unexecuted ancestors
  // merely because the leaf destination was reached.
  const provenDependencies =
    path === "recovery" && recovery?.transitionId
      ? transitionDependencies.filter(
          (dependency) => dependency.connectionId === recovery.transitionId,
        )
      : transitionDependencies;
  for (const dependency of provenDependencies) {
    if (transitionProofs[dependency.connectionId]?.status === "verified") continue;
    transitionProofs[dependency.connectionId] = {
      status: "verified",
      checkId: check.id,
      updatedAt: finishedAt,
    };
    ctx.job?.artifacts.push({
      kind: "campaign-transition-proof",
      capturedAt: finishedAt,
      data: {
        schemaVersion: 1,
        tokenId: `${ctx.job.id}:${dependency.connectionId}`,
        connectionId: dependency.connectionId,
        originScreenId: dependency.originScreenId,
        destination: structuredClone(dependency.destination),
        ...(dependency.expectedApp ? { expectedApp: dependency.expectedApp } : {}),
        checkId: check.id,
        status: "verified",
        verifiedAt: finishedAt,
      },
    });
  }

  // Cleanup already proved its own terminal observation. Never overwrite it with a projected destination.
  const last = transitionDependencies.at(-1);
  if (cleanup.status !== "passed" && last?.destination.kind === "screen") {
    proveNavigationDestination(ctx, {
      screenId: last.destination.screenId,
      source: "transition",
      at: finishedAt,
      token: `${ctx.job?.id ?? "local"}:${last.connectionId}`,
    });
  }
  const coverage = coverageResultFields(ctx, coverageArtifactStart);
  ctx.job?.artifacts.push({
    kind: "campaign-check-result",
    capturedAt: finishedAt,
    data: {
      ...check,
      status: "passed",
      startedAt,
      finishedAt,
      ...coverage,
    },
  });
  ctx.log(
    `check passed: ${check.title}${coverage.coverageNote ? ` — ${coverage.coverageNote}` : ""}`,
  );
}

async function failCheck(
  run: CheckRun,
  path: CheckPath,
  primaryError: unknown,
  cleanup: CleanupOutcome,
  coverageArtifactStart: number,
  allowDefer: boolean,
) {
  const { ctx, device, check, transitionProofs, groups, startedAt } = run;
  const { recovery, transitionDependencies = [] } = check;
  const leafTransitionId = transitionDependencies.at(-1)?.connectionId ?? recovery?.transitionId;
  const cleanupError = cleanup.error;
  const cause = cleanup.status === "failed" ? cleanupError : primaryError;
  const diagnosis = cause instanceof RunFailure ? { failureKind: cause.failureKind } : {};
  const primaryMessage = primaryError !== undefined ? unknownErrorText(primaryError) : undefined;
  const cleanupMessage = cleanup.status === "failed" ? unknownErrorText(cleanupError) : undefined;
  const message =
    primaryMessage && cleanupMessage
      ? `Primary failed: ${primaryMessage}; cleanup failed: ${cleanupMessage}`
      : primaryMessage
        ? primaryMessage
        : `Cleanup failed: ${cleanupMessage}`;
  const finishedAt = now();
  // A successful cleanup proves its explicit terminal screen. Otherwise the
  // current device state stays unknown and no later warm path may trust it.

  if (cleanup.status !== "passed") markNavigationUnknown(ctx, message);
  if (cleanup.status === "failed") {
    await captureCampaignFailureEvidence(device, check, ctx, startedAt, message, "cleanup");
  }
  // A failed browser assertion is the verdict for this Test. Deferring it
  // would run a subsequent step from an unproven screen and turn a product
  // failure into an unrelated request for manual recovery.
  const failedBrowserAssertion =
    primaryError instanceof RecipeAssertionError &&
    cleanup.status !== "failed" &&
    ctx.job?.targetContext?.kind === "browser" &&
    ctx.job.artifacts.some((item) => item.kind === "app-map-test-plan");
  const failedConfirmationTransitionId =
    path === "recovery" && recovery?.transitionId ? recovery.transitionId : undefined;
  if (failedConfirmationTransitionId && !failedBrowserAssertion) {
    await openCircuit(run, failedConfirmationTransitionId, message, finishedAt);
    ctx.log(
      `transition circuit opened: ${failedConfirmationTransitionId} — canonical confirmation failed`,
    );
  }
  if (recovery && allowDefer && !failedConfirmationTransitionId && !failedBrowserAssertion) {
    if (leafTransitionId) {
      const currentProof = transitionProofs[leafTransitionId];
      if (currentProof?.status !== "verified") {
        transitionProofs[leafTransitionId] = {
          status: "needs-confirmation",
          checkId: check.id,
          updatedAt: finishedAt,
          reason: message,
        };
        ctx.job?.artifacts.push({
          kind: "campaign-transition-circuit",
          capturedAt: finishedAt,
          data: {
            schemaVersion: 1,
            connectionId: leafTransitionId,
            checkId: check.id,
            status: "needs-confirmation",
            reason: message,
            updatedAt: finishedAt,
          },
        });
      }
    }

    deferCheck(run, message, finishedAt, {
      ...diagnosis,
      ...(primaryMessage ? { primaryError: primaryMessage } : {}),
      ...(cleanupMessage ? { cleanupError: cleanupMessage } : {}),
    });
    return;
  }
  if (recovery && !failedConfirmationTransitionId) {
    groups[recovery.groupId] = { status: "blocked", reason: message };
  }
  const coverage = coverageResultFields(ctx, coverageArtifactStart);
  ctx.job?.artifacts.push({
    kind: "campaign-check-result",
    capturedAt: finishedAt,
    data: {
      ...check,
      status: "failed",
      ...diagnosis,
      error: message,
      ...(primaryMessage ? { primaryError: primaryMessage } : {}),
      ...(cleanupMessage ? { cleanupError: cleanupMessage } : {}),
      startedAt,
      finishedAt,
      ...coverage,
    },
  });
  ctx.log(
    `check failed: ${check.title} — ${message}${coverage.coverageNote ? ` — ${coverage.coverageNote}` : ""}`,
  );
  if (failedBrowserAssertion) throw primaryError;
}

async function executeCheck(run: CheckRun, path: CheckPath, allowDefer: boolean) {
  const { ctx, device, check, startedAt, execute } = run;
  const coverageArtifactStart = ctx.job?.artifacts.length ?? 0;
  let primaryError: unknown;
  let cleanup: CleanupOutcome;
  try {
    if (path === "recovery") ctx.log(`check recovery: ${check.title} — one canonical path`);
    await execute(path === "recovery" ? check.recovery?.recipeId : undefined);
  } catch (error) {
    primaryError = error ?? new Error("Campaign check failed without an error");
    markNavigationUnknown(
      ctx,
      error instanceof Error ? error.message : `Campaign check ${check.id} failed.`,
    );
    if (prohibitsCleanup(error)) {
      await captureCampaignFailureEvidence(device, check, ctx, startedAt, error.message, "primary");
      if (isCampaignPrerequisiteError(error))
        retainFailedCampaignPrerequisite(ctx, check, startedAt, error, "primary");
      throw error;
    }
    if (!isTargetUnavailableError(error) && !isCancel(error)) {
      await captureCampaignFailureEvidence(
        device,
        check,
        ctx,
        startedAt,
        unknownErrorText(error),
        "primary",
      );
    }
  } finally {
    cleanup = await runCampaignCleanup(run, primaryError);
  }
  if (isTargetUnavailableError(primaryError)) recordTargetUnavailable(run, primaryError, "primary");
  if (cleanup.status === "interrupted")
    recordTargetUnavailable(run, cleanup.error, "cleanup", primaryError);
  if (isCancel(primaryError)) return recordCancellation(run, primaryError, cleanup);
  if (cleanup.status === "cancelled") throw cleanup.error;
  if (primaryError === undefined && cleanup.status !== "failed")
    return passCheck(run, path, cleanup, coverageArtifactStart);
  await failCheck(run, path, primaryError, cleanup, coverageArtifactStart, allowDefer);
}

export async function runCampaignCheck(
  device: Device,
  step: RecipeStep & { check: NonNullable<RecipeStep["check"]> },
  ctx: RecipeStepContext,
  execute: (recipeId?: string, bindings?: Record<string, string>) => Promise<void>,
  options: { allowDefer?: boolean } = {},
): Promise<void> {
  const runtime: RecipeRuntimeState = (ctx.runtime ??= {});
  runtime.campaignCoverageStarted = true;
  const { check } = step;
  const run: CheckRun = {
    device,
    ctx,
    check,
    runtime,
    execute,
    startedAt: now(),
    groups: (runtime.campaignRecoveryGroups ??= {}),
    transitionProofs: (runtime.campaignTransitionProofs ??= {}),
    cancellationCleanupJobId:
      check.cleanup?.onCancel === "run-if-controllable"
        ? (ctx.job?.id ?? getExecutingJobId())
        : undefined,
  };
  const path = await selectCheckPath(run);
  if (path === "blocked" || path === "deferred") return;
  armCompensatingCleanup(run.cancellationCleanupJobId);
  try {
    await executeCheck(run, path, options.allowDefer !== false);
  } finally {
    disarmCompensatingCleanup(run.cancellationCleanupJobId);
  }
}

/** Finish the coverage pass without moving the device again. The original
 * failure and its evidence become the terminal result; the saved recovery
 * metadata remains available to an explicit selective-repair run. */
export function finalizeDeferredCampaignChecks(ctx: RecipeStepContext): void {
  const queue = ctx.runtime?.deferredCampaignChecks?.splice(0) ?? [];
  if (queue.length === 0) return;
  ctx.log(
    `${queue.length} campaign check${queue.length === 1 ? "" : "s"} queued for selective repair`,
  );
  for (const deferred of queue) {
    ctx.job?.artifacts.push({
      kind: "campaign-check-result",
      capturedAt: deferred.deferredAt,
      data: {
        ...deferred.check,
        status: "failed",
        error: deferred.error,
        ...(deferred.failureKind ? { failureKind: deferred.failureKind } : {}),
        startedAt: deferred.startedAt,
        finishedAt: deferred.deferredAt,
        selectiveRepair: {
          status: "pending",
          ...(deferred.check.recovery
            ? {
                recipeId: deferred.check.recovery.recipeId,
                groupId: deferred.check.recovery.groupId,
              }
            : {}),
        },
      },
    });
    ctx.log(`check needs repair: ${deferred.check.title} — ${deferred.error}`);
  }
}

export async function retryDeferredCampaignChecks(
  device: Device,
  ctx: RecipeStepContext,
  executeRecipe: (recipeId: string) => Promise<void>,
  budgetMs = 30_000,
): Promise<void> {
  const queue = ctx.runtime?.deferredCampaignChecks?.splice(0) ?? [];
  if (queue.length === 0) return;
  const startedAt = Date.now();
  ctx.log(`retrying ${queue.length} deferred campaign check${queue.length === 1 ? "" : "s"}`);
  for (const deferred of queue) {
    const recovery = deferred.check.recovery;
    if (!recovery) continue;
    if (Date.now() - startedAt >= budgetMs) {
      const at = Date.now();
      ctx.job?.artifacts.push({
        kind: "campaign-check-result",
        capturedAt: at,
        data: {
          ...deferred.check,
          status: "blocked",
          error: "Blocked: deferred retry budget exhausted",
          dependencyReason: `Deferred retry budget exhausted after ${budgetMs}ms.`,
          startedAt: at,
          finishedAt: at,
        },
      });
      ctx.log(`check blocked: ${deferred.check.title} — retry budget exhausted`);
      continue;
    }
    await runCampaignCheck(
      device,
      { kind: "module", recipeId: recovery.recipeId, check: deferred.check },
      ctx,
      () => executeRecipe(recovery.recipeId),
      { allowDefer: false },
    );
  }
}
