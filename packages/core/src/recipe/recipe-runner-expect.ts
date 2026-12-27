import type { RecipeStep } from "@relay/protocol";
import { browserSessionForDevice } from "../browser/browser-live-handles.js";
import { type Device, sleep } from "../device/device.js";
import {
  captureStillScreenFingerprint,
  waitForTargetVisible,
} from "../device/still-screen-wait.js";
import { isIosRunnerPresenceDrainError } from "../ios/ios-runtime-recovery.js";
import { describeTarget } from "./recipes.js";
import type { RecipeStepContext } from "./recipe-runner-context.js";
import { pollUntil } from "./recipe-runner-readiness.js";
import { DEFAULT_EXPECT_TIMEOUT_MS, isCancel, targetPresent } from "./recipe-runner-support.js";
import {
  boundRecipeWaitMs,
  RecipeAssertionError,
  RECIPE_TRANSIENT_PRESENCE_DRAIN_MS,
  RECIPE_TRANSIENT_PRESENCE_SLEEP_MS,
  TargetVisibleWaitTimeoutError,
} from "./recipe-wait-policy.js";

async function exactTextPresent(device: Device, text: string | undefined) {
  const session = browserSessionForDevice(device);
  if (!session || !text) throw new Error("An exact check needs a browser and visible text.");
  if (session.page.isClosed()) throw new Error("The browser page closed during the check.");
  for (const frame of session.page.frames()) {
    const matches = frame.getByText(text, { exact: true }).filter({ visible: true });
    if (await matches.count()) return true;
  }
  return false;
}

export async function runExpectStep(
  device: Device,
  step: Extract<RecipeStep, { kind: "expect" }>,
  ctx: RecipeStepContext,
) {
  const target = step.target;
  const timeout = boundRecipeWaitMs(step.timeoutMs, DEFAULT_EXPECT_TIMEOUT_MS);
  const timeoutSec = timeout / 1000;
  const label = describeTarget(target);

  if (step.condition === "visible") {
    try {
      if (!target.identifier && !target.ref && !target.label && !target.text) {
        throw new Error(`expect: target has no identifier/ref/label/text`);
      }
      await waitForTargetVisible({
        present: () =>
          step.browserExact
            ? exactTextPresent(device, target.text)
            : targetPresent(device, target, ctx.recordingIosAppBundleId),
        captureFingerprint: () => captureStillScreenFingerprint(device),
        sleep: (ms) => sleep(ms, device),
        timeoutMs: timeout,
        kind: "expect",
        expected: label,
        log: ctx.log,
        isTransientPresenceError: isIosRunnerPresenceDrainError,
        transientBudgetMs: RECIPE_TRANSIENT_PRESENCE_DRAIN_MS,
        transientSleepMs: RECIPE_TRANSIENT_PRESENCE_SLEEP_MS,
      });
    } catch (err) {
      if (isCancel(err)) throw err;
      // Transport/runner failures retain their original receipt. Only the
      // wait loop exhausting the authored condition budget is an assertion.
      if (!(err instanceof TargetVisibleWaitTimeoutError)) throw err;
      throw new RecipeAssertionError(`expect: "${label}" not visible after ${timeoutSec}s`);
    }
  } else {
    // condition === "gone": poll until the target no longer resolves.
    const end = Date.now() + timeout;
    if (
      !(await pollUntil(
        device,
        end,
        async () => !(await targetPresent(device, target, ctx.recordingIosAppBundleId)),
      ))
    ) {
      throw new RecipeAssertionError(`expect: "${label}" still visible after ${timeoutSec}s`);
    }
  }
}
