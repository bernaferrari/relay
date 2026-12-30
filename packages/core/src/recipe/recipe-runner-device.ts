import type { RecipeStep } from "@relay/protocol";
import type { Device } from "../device/device.js";
import { now } from "../collaboration/events.js";
import type { RecipeStepContext } from "./recipe-runner-context.js";
import {
  base,
  clipboardWrite,
  clipboardRead,
  clipboardPaste,
  clipboardCopy,
  changeAndroidAppBuild,
  closeApp,
  inspectAndroidApp,
  setAndroidAppLocale,
  openUrl,
  openAppSwitcher,
  rotateDevice,
  keyboardAction,
  alertAction,
  updateSetting,
  captureNetwork,
  manageLogs,
  setAndroidLockState,
} from "../device/device.js";
import { openAppAndVerifyForeground } from "./recipe-runner-app.js";
import { runAppBackgroundStep } from "./recipe-runner-qa-steps.js";
import { appStepExpectedLabels } from "../semantic/semantic-readiness.js";
import {
  awaitAndroidSemanticReadiness,
  isAndroidSemanticReadinessTarget,
} from "./recipe-runner-readiness.js";
import { RecipeAssertionError } from "./recipe-wait-policy.js";
import { clipboardExpectationError } from "./recipe-runner-support.js";
import { setAndroidMobileData } from "../android/android-mobile-data.js";

export async function runClipboardStep(
  device: Device,
  step: Extract<RecipeStep, { kind: "clipboard" }>,
  ctx: RecipeStepContext,
): Promise<void> {
  if (step.action === "write") return clipboardWrite(device, step.text ?? "");
  if (step.action === "paste") {
    const text = step.text ?? (await clipboardRead(device));
    await clipboardPaste(device, text, step.target!);
    ctx.log(`clipboard: pasted ${text.length} character(s) through the system menu`);
    return;
  }
  const copy = step.action === "copy";
  const value = copy
    ? await clipboardCopy(device, step.target!, step.expect)
    : await clipboardRead(device);
  ctx.log(
    copy
      ? `clipboard: copied ${value.length} character(s) through the system menu`
      : `clipboard: read ${value.length} character(s)`,
  );
  if (step.expect !== undefined) {
    const ok = step.match === "contains" ? value.includes(step.expect) : value === step.expect;
    if (!ok) throw clipboardExpectationError(value, step.expect, step.match);
  }
}

export async function runAppStep(
  device: Device,
  step: Extract<RecipeStep, { kind: "app" }>,
  ctx: RecipeStepContext,
): Promise<void> {
  const { log, job } = ctx;
  if (step.action === "background") {
    await runAppBackgroundStep(device, step, ctx);
    return;
  }
  if (step.action === "switcher") {
    await openAppSwitcher(device);
    return;
  }
  if (step.action === "close") {
    await closeApp(device, step.app);
    return;
  }
  if (step.action === "open") {
    if (step.url) await openUrl(device, step.url);
    else
      await openAppAndVerifyForeground(
        device,
        step.app!,
        step.relaunch === undefined ? undefined : { relaunch: step.relaunch },
        log,
      );
    const expectedLabels = appStepExpectedLabels(step);
    if (expectedLabels.length && isAndroidSemanticReadinessTarget()) {
      await awaitAndroidSemanticReadiness(device, expectedLabels, ctx);
      log(`semantic readiness: ${expectedLabels.join(", ")}`);
    }
    return;
  }
  if (step.action === "set-locale") {
    await setAndroidAppLocale(step.app!, step.locale!);
    log(`app locale: ${step.app} → ${step.locale}`);
    return;
  }
  const build =
    step.action === "install" || step.action === "update" || step.action === "uninstall"
      ? await changeAndroidAppBuild({
          action: step.action,
          packageName: step.app!,
          artifact: step.artifact,
        })
      : await inspectAndroidApp(step.app!);
  const expected = step.version;
  const versionMatches =
    expected === undefined
      ? undefined
      : step.versionMatch === "contains"
        ? build.versionName?.includes(expected) === true
        : build.versionName === expected;

  job?.artifacts.push({
    kind: "app-build",
    capturedAt: now(),
    data: {
      action: step.action,
      ...build,
      ...(expected !== undefined
        ? {
            expectedVersion: expected,
            versionMatch: step.versionMatch ?? "exact",
            versionMatches,
          }
        : {}),
      ...(step.artifact ? { artifact: step.artifact } : {}),
    },
  });
  if (build.versionName && job) {
    job.appVersion = build.versionName;
    job.resolvedInputs[step.as ?? "app_version"] = build.versionName;
  }
  log(
    `app build: ${build.packageName} · ${build.installed ? (build.versionName ?? "installed (version unavailable)") : "not installed"}`,
  );
  if (step.action === "assert-installed" && !build.installed) {
    throw new RecipeAssertionError(`app build: ${step.app} is not installed`);
  }
  if (step.action === "assert-not-installed" && build.installed) {
    throw new RecipeAssertionError(
      `app build: ${step.app} is installed (${build.versionName ?? "version unavailable"})`,
    );
  }
  if (expected !== undefined && versionMatches === false) {
    const Failure = build.versionName !== undefined ? RecipeAssertionError : Error;
    throw new Failure(
      `app build: ${step.app} version ${JSON.stringify(build.versionName ?? "unknown")} does not ${step.versionMatch === "contains" ? "contain" : "equal"} ${JSON.stringify(expected)}`,
    );
  }
}

export async function runDeviceStep(
  device: Device,
  step: Extract<
    RecipeStep,
    {
      kind:
        | "device"
        | "rotate"
        | "settings"
        | "location"
        | "permission"
        | "alert"
        | "network"
        | "logs";
    }
  >,
  ctx: RecipeStepContext,
): Promise<void> {
  const { log, job } = ctx;
  switch (step.kind) {
    case "device":
      if (step.action === "lock" || step.action === "unlock")
        await setAndroidLockState(step.action);
      else await keyboardAction(device, step.action === "keyboard-dismiss" ? "dismiss" : "enter");
      break;
    case "rotate":
      // The confirmed rotation advances the iOS input fence, which re-keys
      // runtimeBoundsCache; no explicit invalidation is needed here.
      await rotateDevice(device, step.orientation);
      break;
    case "settings": {
      if (step.setting === "mobile-data") {
        if (step.state !== "on" && step.state !== "off") {
          throw new Error('settings mobile-data requires state: "on" | "off"');
        }
        await setAndroidMobileData(step.state);
        job?.artifacts.push({
          kind: "device-setting",
          capturedAt: now(),
          data: { setting: "mobile-data", state: step.state },
        });
        break;
      }
      const common = { ...base(), setting: step.setting };
      const result =
        step.setting === "appearance"
          ? await updateSetting(device, {
              ...common,
              setting: "appearance",
              state: step.state as "light" | "dark" | "toggle",
            })
          : await updateSetting(device, {
              ...common,
              setting: step.setting as "wifi" | "airplane" | "location" | "animations",
              state: step.state as "on" | "off",
            });
      job?.artifacts.push({ kind: "device-setting", capturedAt: now(), data: result });
      break;
    }
    case "location": {
      const result = await updateSetting(device, {
        ...base(),
        setting: "location",
        state: "set",
        latitude: step.latitude,
        longitude: step.longitude,
      });
      job?.artifacts.push({ kind: "location", capturedAt: now(), data: result });
      break;
    }
    case "permission": {
      const result = await updateSetting(
        device,
        step.permission === "photos"
          ? {
              ...base(),
              setting: "permission" as const,
              state: step.action,
              permission: "photos" as const,
              // agent-device versions since the mode-aware permission form require
              // an explicit photos mode; the modeless recipe step predates it and
              // always meant full access.
              mode: "full" as const,
            }
          : {
              ...base(),
              setting: "permission" as const,
              state: step.action,
              permission: step.permission,
            },
      );
      job?.artifacts.push({ kind: "permission", capturedAt: now(), data: result });
      break;
    }
    case "alert": {
      const result = await alertAction(device, step.action, step.timeoutMs);
      job?.artifacts.push({ kind: "alert", capturedAt: now(), data: result });
      break;
    }
    case "network": {
      const include = step.include ?? "summary";
      if (
        (include === "body" || include === "all") &&
        !ctx.job?.evidencePolicy?.sensitive["network-body"]
      ) {
        throw new Error("network body capture requires consent in Settings → Privacy & evidence");
      }
      const result = await captureNetwork(device, {
        action: step.action,
        include,
        limit: step.limit,
      });
      job?.artifacts.push({ kind: "network", capturedAt: now(), data: result });
      log(`network: captured ${include}`);
      break;
    }
    case "logs": {
      const result = await manageLogs(device, { action: step.action, message: step.message });
      job?.artifacts.push({ kind: "device-log", capturedAt: now(), data: result });
      break;
    }
  }
}
