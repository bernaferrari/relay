/** Recipe execution dispatch. Cancellation always escapes strategy fallbacks. */
import { runDownloadStep } from "../media/media-download.js";
import { runMediaCheckStep } from "../media/media-check.js";
import { runAudioRecordStep } from "./recipe-audio-output.js";
import type { Device } from "../device/device.js";
import {
  conditionalTargetPresent,
  isCancel,
  isAccessibilityTreeUnreadable,
  resolvePointForDevice,
} from "./recipe-runner-support.js";
import { waitForResponseCompletion } from "./recipe-response-completion.js";
import {
  describeCoverageStepReason,
  inspectSetupSkip,
  isLeftoverInspectPeek,
  leftoverSkipForbidden,
} from "./coverage-step-outcome.js";
import {
  campaignExecutionStep,
  invalidateVerifiedScreen,
  stepBreaksVerifiedScreen,
  type RecipeStepContext,
} from "./recipe-runner-context.js";
import {
  boundCoverageExpectScreen,
  rejectForbiddenCoverageEffect,
} from "../campaign/campaign-recovery-effects.js";
import { pressKey, sleep, swipeGesture } from "../device/device.js";
import { now } from "../collaboration/events.js";
import type { RecipeStep } from "@relay/protocol";
import { describeTarget } from "./recipe-presentation.js";
import { assertRecipeStepPlatformSupport } from "./recipe-platform-support.js";
import {
  runEvaluateVisualStep,
  runIdentityIgnoreStep,
  runOfflineStep,
  runUploadStep,
} from "./recipe-runner-qa-steps.js";
import { runExpectStep, runWaitForStep, runExpectSetStep } from "./recipe-runner-expect.js";
import { runLayoutAssertionStep } from "./recipe-runner-layout-assertion.js";
import { runTourStep } from "./recipe-runner-tour.js";
import { captureRecipeScreenshot, runExpectScreenStep } from "./recipe-runner-screen.js";
import { runCampaignCheck } from "./recipe-runner-campaign-checks.js";
import {
  runCaptureSurfaceStep,
  runScrollOrRevealStep,
  runTapStep,
  runTypeStep,
} from "./recipe-runner-extended-steps.js";
import { rethrowIosMutationOutcomeUnknown } from "../ios/ios-mutation-policy.js";
import { rethrowInputOutcomeUnknown } from "../device/input-not-dispatched.js";
import { runPauseStep } from "./recipe-runner-pause.js";
import { runActStep } from "./recipe-runner-act.js";
import { runRecipeActuationStep } from "./recipe-runner-actuation.js";
import { runInboxStep } from "./recipe-runner-inbox.js";

import { runAppStep, runDeviceStep, runClipboardStep } from "./recipe-runner-device.js";
import { runControlStep } from "./recipe-runner-control.js";
import { runContentStep } from "./recipe-runner-content.js";

export { isRightToLeftRun, resolveRecipeStep } from "./recipe-runner-support.js";
export type { RecipeStepContext } from "./recipe-runner-context.js";
export { DEFAULT_HUMAN_CHECKPOINT_TIMEOUT_MS } from "./recipe-runner-readiness.js";
export { refMatchesRecordedTarget, screenIdentityMatches } from "./recipe-target-match.js";

async function runRequiredRecipeStep(
  device: Device,
  step: RecipeStep,
  ctx: RecipeStepContext,
): Promise<void> {
  const { log, job } = ctx;
  const runChild = (concrete: RecipeStep) => runRecipeStep(device, concrete, ctx);
  rejectForbiddenCoverageEffect(step, ctx);
  assertRecipeStepPlatformSupport(step);
  if (stepBreaksVerifiedScreen(step)) invalidateVerifiedScreen(ctx);
  switch (step.kind) {
    case "tap":
      try {
        await runTapStep(device, step, ctx);
        if (step.coverage === "transition") {
          job?.artifacts.push({
            kind: "coverage-step-result",
            capturedAt: now(),
            data: {
              reason: "transition-executed" as const,
              coverage: "transition" as const,
              stepId: step.id,
              stepKind: step.kind,
            },
          });
          log(describeCoverageStepReason("transition-executed"));
        }
      } finally {
        invalidateVerifiedScreen(ctx);
      }
      break;
    case "type": {
      try {
        await runTypeStep(device, step, ctx);
      } finally {
        invalidateVerifiedScreen(ctx);
      }
      break;
    }
    case "scroll":
    case "reveal":
      return runScrollOrRevealStep(device, step, ctx);
    case "swipe": {
      invalidateVerifiedScreen(ctx);
      const { from, to, durationMs } = step;
      await swipeGesture(
        device,
        await resolvePointForDevice(device, from),
        await resolvePointForDevice(device, to),
        durationMs ?? 250,
      );
      break;
    }
    case "key":
      invalidateVerifiedScreen(ctx);
      await pressKey(device, step.key);
      break;
    case "hover":
    case "select":
    case "press-key":
    case "drag":
    case "upload-file":
    case "switch-tab":
      return runRecipeActuationStep(device, step, ctx);
    case "sleep":
      invalidateVerifiedScreen(ctx);
      await sleep(step.ms, device);
      break;
    case "screenshot": {
      await captureRecipeScreenshot(
        device,
        step.caption,
        ctx,
        {},
        {
          ...(step.review ? { review: step.review } : {}),
          ...(step.id ? { stepId: step.id } : {}),
        },
      );
      break;
    }
    case "capture-surface": {
      try {
        await runCaptureSurfaceStep(step, ctx);
      } finally {
        if (step.forceRecapture === true) invalidateVerifiedScreen(ctx);
      }
      break;
    }
    case "tour":
      return runTourStep(device, step, log, job);
    case "wait-for":
      return runWaitForStep(device, step, ctx);
    case "wait-response":
      return waitForResponseCompletion(device, step, ctx);
    case "expect":
      return runExpectStep(device, step, ctx);
    case "expect-set":
      return runExpectSetStep(device, step);
    case "assert-layout": {
      await runLayoutAssertionStep(device, step, {
        log,
        artifacts: job?.artifacts ?? ctx.artifacts,
      });
      break;
    }
    case "expect-screen": {
      return runExpectScreenStep(device, boundCoverageExpectScreen(step, ctx), ctx);
    }
    case "extract":
    case "assert-content":
    case "evaluate-semantic":
      return runContentStep(device, step, ctx);
    case "evaluate-visual":
      return runEvaluateVisualStep(device, step, ctx, runChild);
    case "act":
      return runActStep(device, step, ctx, runChild);
    case "inbox":
      return runInboxStep(device, step, ctx, runChild);
    case "identity-ignore":
      runIdentityIgnoreStep(step, ctx);
      break;
    case "offline":
      return runOfflineStep(device, step, ctx);
    case "download":
      return runDownloadStep(device, step, ctx);
    case "media-check":
      return runMediaCheckStep(step, ctx);
    case "audio-record":
      return runAudioRecordStep(device, step, ctx);
    case "upload":
      return runUploadStep(device, step, ctx);
    case "pause": {
      return runPauseStep(device, step, ctx, runRecipeStep);
    }
    case "review":
    case "flow":
    case "module":
    case "branch":
    case "repeat":
    case "script":
      return runControlStep(device, step, ctx, runRecipeStep);
    case "clipboard":
      return runClipboardStep(device, step, ctx);
    case "app":
      return runAppStep(device, step, ctx);
    default:
      return runDeviceStep(device, step, ctx);
  }
}

export async function runRecipeStep(
  device: Device,
  step: RecipeStep,
  ctx: RecipeStepContext,
): Promise<void> {
  ctx.runtime ??= {};
  if (isLeftoverInspectPeek(step)) {
    ctx.runtime.leftoverInspectUnproven = true;
    ctx.log("optional wait-for: skipped — leftover inspect peek does not read the tree");
    ctx.job?.artifacts.push({
      kind: "optional-step-skipped",
      capturedAt: now(),
      data: {
        stepId: step.id,
        stepKind: step.kind,
        message: "leftover inspect peek does not read the tree",
      },
    });
    return;
  }
  if (ctx.runtime.leftoverInspectUnproven) {
    if (step.when?.condition === "present") {
      ctx.runtime.leftoverInspectUnproven = false;
      ctx.log(
        `conditional ${step.kind}: skipped — leftover opener unproven (leftover inspect peek did not read the tree)`,
      );
      ctx.job?.artifacts.push({
        kind: "conditional-step-skipped",
        capturedAt: now(),
        data: {
          stepId: step.id,
          stepKind: step.kind,
          condition: step.when.condition,
          target: step.when.target,
          observed: "unproven",
        },
      });
      return;
    }
    if (step.optional !== true) {
      ctx.runtime.leftoverInspectUnproven = false;
    }
  }
  if (step.when) {
    invalidateVerifiedScreen(ctx);
    let present: boolean;
    try {
      present = await conditionalTargetPresent(device, step.when, ctx.recordingIosAppBundleId);
    } catch (error) {
      rethrowIosMutationOutcomeUnknown(error);
      if (isCancel(error)) throw error;
      if (step.when.condition === "present" && isAccessibilityTreeUnreadable(error)) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.log(`conditional ${step.kind}: skipped — leftover opener unproven (${message})`);
        ctx.job?.artifacts.push({
          kind: "conditional-step-skipped",
          capturedAt: now(),
          data: {
            stepId: step.id,
            stepKind: step.kind,
            condition: step.when.condition,
            target: step.when.target,
            observed: "unreadable",
          },
        });
        return;
      }
      throw error;
    }
    const shouldRun = step.when.condition === "present" ? present : !present;
    if (!shouldRun && leftoverSkipForbidden(step)) {
      // Coverage:transition leftover skip cannot prove the required opener.
    } else if (!shouldRun) {
      const inspectSkip = inspectSetupSkip(step);
      const message = inspectSkip
        ? describeCoverageStepReason("inspect-setup-skipped")
        : `${describeTarget(step.when.target)} is ${present ? "present" : "absent"}`;
      ctx.log(inspectSkip ? message : `conditional ${step.kind}: skipped — ${message}`);
      ctx.job?.artifacts.push({
        kind: "conditional-step-skipped",
        capturedAt: now(),
        data: {
          stepId: step.id,
          stepKind: step.kind,
          condition: step.when.condition,
          target: step.when.target,
          observed: present ? "present" : "absent",
          ...(inspectSkip
            ? { reason: "inspect-setup-skipped" as const, coverage: "inspect" as const }
            : {}),
        },
      });
      return;
    }
  }
  if (step.check) {
    await runCampaignCheck(
      device,
      step as RecipeStep & { check: NonNullable<RecipeStep["check"]> },
      ctx,
      (recipeId, bindings) =>
        runRequiredRecipeStep(device, campaignExecutionStep(step, recipeId, bindings), ctx),
    );
    return;
  }
  if (!step.optional) {
    await runRequiredRecipeStep(device, step, ctx);
    return;
  }
  try {
    await runRequiredRecipeStep(device, step, ctx);
  } catch (error) {
    rethrowIosMutationOutcomeUnknown(error);
    rethrowInputOutcomeUnknown(error);
    if (isCancel(error)) throw error;
    const message = error instanceof Error ? error.message : String(error);
    ctx.log(`optional ${step.kind}: skipped — ${message}`);
    ctx.job?.artifacts.push({
      kind: "optional-step-skipped",
      capturedAt: now(),
      data: { stepId: step.id, stepKind: step.kind, message },
    });
  }
}
