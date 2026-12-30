import { unknownErrorText } from "../unknown-text.js";
import type { RecipeStep } from "@relay/protocol";
import type { Device } from "../device/device.js";
import { now } from "../collaboration/events.js";
import { runWithCancellationShield } from "../execution/control.js";
import { isTerminalInputError } from "../device/input-not-dispatched.js";
import {
  IosMutationRejectedError,
  isTerminalIosMutationError,
} from "../ios/ios-mutation-policy.js";
import { isTargetUnavailableError } from "../target/target-unavailable.js";
import {
  currentVerifiedScreen,
  markNavigationUnknown,
  type RecipeStepContext,
} from "./recipe-runner-context.js";
import {
  captureCampaignFailureEvidence,
  isCampaignPrerequisiteError,
  retainFailedCampaignPrerequisite,
} from "./recipe-runner-campaign-support.js";
import { isCancel } from "./recipe-runner-support.js";

export type CampaignExecution = {
  device: Device;
  check: NonNullable<RecipeStep["check"]>;
  ctx: RecipeStepContext;
  startedAt: number;
  execute: (recipeId?: string, bindings?: Record<string, string>) => Promise<void>;
  cancellationCleanupJobId: string | null | undefined;
};

export type CleanupOutcome =
  | { status: "passed" | "skipped" | "not-configured"; error?: never }
  | { status: "failed" | "cancelled" | "interrupted"; error: unknown };

export function prohibitsCleanup(error: unknown) {
  return (
    isTerminalIosMutationError(error) ||
    isTerminalInputError(error) ||
    isCampaignPrerequisiteError(error)
  );
}

function skipReason(error: unknown) {
  if (isCampaignPrerequisiteError(error))
    return "Screen identity is unproven; cleanup cannot replace the failed prerequisite.";
  if (error instanceof IosMutationRejectedError)
    return "The native selector was rejected before input; cleanup cannot replace the refused action.";
  if (prohibitsCleanup(error))
    return "Native input could not be safely verified; no cleanup command is safe.";
  if (isTargetUnavailableError(error))
    return "The target disappeared; no further device mutations are safe.";
}

function terminalCleanupFailure(error: unknown) {
  if (isCampaignPrerequisiteError(error))
    return "Cleanup screen identity is unproven; no dependent check can use it.";
  if (error instanceof IosMutationRejectedError)
    return "The native cleanup selector was rejected before input; no further command is permitted.";
  if (prohibitsCleanup(error))
    return "An iOS cleanup mutation has an unknown outcome; no further command is safe.";
}

/** Never reuse the primary observation as proof that compensating cleanup succeeded. */
export async function runCampaignCleanup(
  run: CampaignExecution,
  primaryError: unknown,
): Promise<CleanupOutcome> {
  const { ctx, check, execute, cancellationCleanupJobId, device } = run;
  const { cleanup } = check;
  if (!cleanup) return { status: "not-configured" };
  const startedAt = now();
  const record = (
    status: CleanupOutcome["status"],
    details: {
      reason?: string;
      error?: string;
      observedScreenId?: string;
      observedAt?: number;
      verifiedAt?: number;
    },
  ) => {
    const finishedAt = status === "skipped" ? startedAt : now();
    ctx.job?.artifacts.push({
      kind: "campaign-check-cleanup",
      capturedAt: finishedAt,
      data: {
        checkId: check.id,
        recipeId: cleanup.recipeId,
        terminalScreenId: cleanup.terminalScreenId,
        status,
        startedAt,
        finishedAt,
        ...details,
      },
    });
    const message = details.reason ?? details.error;
    ctx.log(`check cleanup ${status}: ${check.title}${message ? ` — ${message}` : ""}`);
  };
  const reason = skipReason(primaryError);
  if (reason) {
    record("skipped", { reason });
    return { status: "skipped" };
  }
  if (ctx.runtime) {
    ctx.runtime.observation = undefined;
    markNavigationUnknown(
      ctx,
      `Cleanup ${cleanup.recipeId} requires a fresh terminal observation.`,
    );
  }
  const cancelled = isCancel(primaryError);
  if (cancelled && cleanup.onCancel === "skip") {
    record("skipped", { reason: "The frozen cleanup policy skips cancellation." });
    return { status: "skipped" };
  }
  const perform = () => execute(cleanup.recipeId, cleanup.bindings);
  try {
    await (cancelled ? runWithCancellationShield(cancellationCleanupJobId, perform) : perform());
  } catch (error) {
    const terminal = terminalCleanupFailure(error);
    const message = unknownErrorText(error);
    if (terminal) {
      record(
        error instanceof IosMutationRejectedError || isCampaignPrerequisiteError(error)
          ? "failed"
          : "interrupted",
        { error: message, reason: terminal },
      );
      await captureCampaignFailureEvidence(device, check, ctx, run.startedAt, message, "cleanup");
      if (isCampaignPrerequisiteError(error))
        retainFailedCampaignPrerequisite(ctx, check, run.startedAt, error, "cleanup");
      throw error;
    }
    const status = isCancel(error)
      ? "cancelled"
      : isTargetUnavailableError(error)
        ? "interrupted"
        : "failed";
    record(status, { error: message });
    return { status, error };
  }
  const observation = currentVerifiedScreen(ctx.runtime);
  if (!(
    observation &&
    observation.screenId === cleanup.terminalScreenId &&
    observation.observedAt >= startedAt &&
    observation.verifiedAt >= startedAt
  )) {
    const message = observation
      ? `Cleanup did not prove terminal screen ${cleanup.terminalScreenId}; fresh observation was ${observation.screenId}.`
      : `Cleanup did not produce a fresh post-cleanup observation for terminal screen ${cleanup.terminalScreenId}.`;
    record("failed", {
      error: message,
      ...(observation ? { observedScreenId: observation.screenId } : {}),
    });
    return { status: "failed", error: new Error(message) };
  }
  record("passed", {
    observedScreenId: observation.screenId,
    observedAt: observation.observedAt,
    verifiedAt: observation.verifiedAt,
  });
  return { status: "passed" };
}
