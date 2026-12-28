import { LabDeliveryTimeout } from "@relay/qa-lab";
import { RecipeAssertionError } from "./recipe-wait-policy.js";
import { setDurableSessionPaused } from "../session/session-durable-worker.js";
import { enterLabSms } from "./recipe-runner-lab-sms.js";
import {
  sessionPhoneLease,
  requireVerificationPhones,
} from "../session/session-verification-phones.js";
import type { TestJob } from "../session/session-contract.js";
import type { Device } from "../device/device.js";
import { boundedHumanCheckpointTimeoutMs } from "./recipe-runner-readiness.js";
import {
  cooperativeCheckpointWithTimeout,
  HumanCheckpointTimeoutError,
  requestPause,
  requestResume,
} from "../execution/control.js";
import { publish, now } from "../collaboration/events.js";
import { describeTarget, type RecipeStep } from "./recipes.js";
import type { RecipeStepContext } from "./recipe-runner-context.js";

/** Human and synthetic checkpoints both require the signed-in assertion. */
export async function runPauseStep(
  device: Device,
  step: Extract<RecipeStep, { kind: "pause" }>,
  ctx: RecipeStepContext,
  runStep: (device: Device, step: RecipeStep, ctx: RecipeStepContext) => Promise<void>,
): Promise<void> {
  const { log, job } = ctx;
  if (!job) throw new Error("pause: no job to pause (standalone step execution)");
  if (step.verificationPhone !== undefined || step.labSms !== undefined)
    requireVerificationPhones(job, [step]);
  if (step.verificationPhone && ctx.runtime) ctx.runtime.verifyingPhone = true;
  if (!step.labSms) await waitForOperator(job, step, ctx);
  else if (!step.verifyAfter) throw Error("Missing signed-in check for QA lab SMS.");
  if (!step.verifyAfter) return;
  const verificationStartedAt = now();
  const condition = step.verifyAfter.condition ?? "visible";
  const kind = step.labSms ? "lab-sms-verified" : "human-intervention-verified";
  const target = { ...step.verifyAfter.target };
  if (step.labSms) delete target.ref;
  let entered = !step.labSms;
  try {
    if (step.labSms) {
      const lease = sessionPhoneLease(job);
      const alias = step.verificationPhone;
      if (!lease || !alias) throw Error("Missing automated QA lab reservation.");
      const timeoutMs = Math.min(120000, boundedHumanCheckpointTimeoutMs(step.timeoutMs));
      job.waitingFor = {
        kind: "lab-sms",
        verificationPhone: alias,
        since: verificationStartedAt,
        timeoutMs,
      };
      job.artifacts.push({
        kind: "lab-sms-requested",
        capturedAt: verificationStartedAt,
        data: { verificationPhone: alias, timeoutMs },
      });
      log("Waiting for a matching QA lab SMS delivery.");
      await enterLabSms(device, job.id, lease, alias, step.labSms, target, timeoutMs);
      entered = true;
      if (ctx.runtime) ctx.runtime.observation = undefined;
    }
    await runStep(
      device,
      {
        kind: "expect",
        target,
        condition,
        ...(step.verifyAfter.timeoutMs !== undefined
          ? { timeoutMs: step.verifyAfter.timeoutMs }
          : {}),
      },
      step.verificationPhone ? { ...ctx, log: () => {} } : ctx,
    );
    if (step.verificationPhone && ctx.runtime) ctx.runtime.verifyingPhone = false;
    job.artifacts.push({
      kind,
      capturedAt: now(),
      data: {
        passed: true,
        target,
        condition,
        durationMs: now() - verificationStartedAt,
      },
    });
    log(
      step.labSms
        ? "QA lab SMS sign-in verified."
        : `human checkpoint: verified ${describeTarget(target)} ${condition}`,
    );
  } catch (error) {
    // Driver errors may contain the current screen. Preserve cancellation
    // and ownership semantics without persisting raw challenge diagnostics.
    const failure =
      !step.verificationPhone ||
      error instanceof LabDeliveryTimeout ||
      (error instanceof Error &&
        ["JobCancelledError", "JobControlOwnershipError"].includes(error.name))
        ? error
        : !entered
          ? new Error(
              "Could not confirm the lab SMS and enter it in a unique test field. Check the receiver and control labels.",
            )
          : error instanceof RecipeAssertionError
            ? new RecipeAssertionError(
                "The signed-in control did not appear after phone verification.",
              )
            : new Error("Could not verify the signed-in screen after phone verification.");
    job.artifacts.push({
      kind,
      capturedAt: now(),
      data: {
        passed: false,
        target,
        condition,
        durationMs: now() - verificationStartedAt,
        error: failure instanceof Error ? failure.message : String(failure),
      },
    });
    throw failure;
  } finally {
    if (step.labSms) job.waitingFor = undefined;
  }
}

async function waitForOperator(
  job: TestJob,
  step: Extract<RecipeStep, { kind: "pause" }>,
  ctx: RecipeStepContext,
) {
  const { log } = ctx;
  const checkpointStartedAt = now();
  const checkpointTimeoutMs = boundedHumanCheckpointTimeoutMs(
    step.timeoutMs ?? ctx.defaultHumanCheckpointTimeoutMs,
  );
  const reason = step.reason ?? "other";
  const resumeLabel = step.resumeLabel ?? "Continue test";
  log(`⏸ ${step.message}`);
  if (job.workerId) setDurableSessionPaused(job.id, true);
  job.status = "paused";
  job.waitingFor = {
    kind: "human",
    message: step.message,
    reason,
    resumeLabel,
    ...(step.verificationPhone ? { verificationPhone: step.verificationPhone } : {}),
    since: checkpointStartedAt,
    timeoutMs: checkpointTimeoutMs,
    ...(step.verifyAfter
      ? {
          verifyAfter: {
            ...step.verifyAfter,
            condition: step.verifyAfter.condition ?? "visible",
          },
        }
      : {}),
  };
  job.artifacts.push({
    kind: "human-intervention-requested",
    capturedAt: checkpointStartedAt,
    data: { reason, message: step.message, resumeLabel, timeoutMs: checkpointTimeoutMs },
  });
  requestPause(job.id);
  publish({ type: "job.paused", at: now(), jobId: job.id, action: job.action });
  publish({
    type: "job.log",
    at: now(),
    jobId: job.id,
    line: `==> waiting for you: ${step.message}`,
    level: "info",
  });
  try {
    await cooperativeCheckpointWithTimeout(job.id, checkpointTimeoutMs);
  } catch (error) {
    if (error instanceof HumanCheckpointTimeoutError) {
      job.artifacts.push({
        kind: "human-intervention-expired",
        capturedAt: now(),
        data: {
          reason,
          message: step.message,
          waitedMs: now() - checkpointStartedAt,
          timeoutMs: checkpointTimeoutMs,
          error: error instanceof Error ? error.message : String(error),
        },
      });
    }
    throw error;
  } finally {
    requestResume(job.id);
    job.waitingFor = undefined;
  }
  job.artifacts.push({
    kind: "human-intervention-completed",
    capturedAt: now(),
    data: { reason, message: step.message, waitedMs: now() - checkpointStartedAt },
  });
  job.status = "running";
}
