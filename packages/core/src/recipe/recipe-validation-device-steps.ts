import type { RecipeStep } from "@relay/protocol";
import {
  MAX_WAIT_MS,
  PARAMETER_NAME,
  parseTarget,
  stepErr,
} from "./recipe-validation-primitives.js";

function validateApp(step: Extract<RecipeStep, { kind: "app" }>, index: number) {
  const { action, app, url, backgroundMs } = step;
  if (step.as !== undefined && !PARAMETER_NAME.test(step.as))
    throw stepErr(index, "app.as must be a valid variable name");
  if (action === "open" && app === undefined && url === undefined)
    throw stepErr(index, "app open requires app or url");
  if (action !== "open" && action !== "switcher" && !app?.trim())
    throw stepErr(index, `${action} requires app package or bundle identifier`);
  if (action === "set-locale" && !step.locale?.trim())
    throw stepErr(index, "set-locale requires a BCP-47 locale");
  if ((action === "install" || action === "update") && !step.artifact?.trim())
    throw stepErr(index, `${action} requires a local APK artifact path`);
  if (action === "assert-not-installed" && step.version !== undefined)
    throw stepErr(index, "assert-not-installed cannot include a version");
  if (backgroundMs !== undefined) {
    if (action !== "background")
      throw stepErr(index, "backgroundMs is only valid with app action background");
    if (backgroundMs < 0 || backgroundMs > 300_000)
      throw stepErr(index, "app.backgroundMs must be between 0 and 300000");
  }
}

function validateMedia(step: Extract<RecipeStep, { kind: "media-check" }>, index: number) {
  for (const key of ["width", "height", "minDurationMs", "minBytes"] as const) {
    const value = step[key];
    if (value !== undefined && (!Number.isSafeInteger(value) || value <= 0))
      throw stepErr(index, `media-check.${key} must be a positive integer`);
  }
  if (step.sourceFile !== undefined && !step.sourceFile.trim())
    throw stepErr(index, "media-check.sourceFile must be nonempty");
  if (step.relation && !step.sourceFile)
    throw stepErr(index, "media-check.relation requires sourceFile");
}

/** The protocol owns field types and enums. Only runtime limits, dependencies
 * and target semantics need additional checks at the execution boundary. */
export function parseDeviceRecipeStep(step: RecipeStep, index: number): RecipeStep | undefined {
  switch (step.kind) {
    case "app":
      validateApp(step, index);
      break;
    case "settings": {
      const powerState = step.state === "on" || step.state === "off";
      if ((step.setting === "appearance") === powerState)
        throw stepErr(index, "settings state is not valid for this setting");
      break;
    }
    case "location":
      if (Math.abs(step.latitude) > 90 || Math.abs(step.longitude) > 180)
        throw stepErr(index, "location coordinates are out of range");
      break;
    case "alert":
      if (step.timeoutMs !== undefined && (step.timeoutMs < 0 || step.timeoutMs > MAX_WAIT_MS))
        throw stepErr(index, "alert.timeoutMs is invalid");
      break;
    case "network":
      if (step.limit !== undefined && (step.limit < 1 || step.limit > 1000))
        throw stepErr(index, "network.limit must be between 1 and 1000");
      break;
    case "download":
    case "media-check":
    case "audio-record":
    case "upload":
      if (!step.file.trim()) throw stepErr(index, `${step.kind}.file is required`);
      if (step.kind === "media-check") {
        validateMedia(step, index);
        break;
      }
      if (
        step.kind === "audio-record" &&
        (!Number.isInteger(step.durationMs) || step.durationMs < 250 || step.durationMs > 30_000)
      )
        throw stepErr(index, "audio-record.durationMs must be from 250 to 30000");
      if (step.target !== undefined)
        return { ...step, target: parseTarget(step.target, index, "target") };
      break;
    case "device":
    case "rotate":
    case "permission":
    case "logs":
    case "offline":
      break;
    default:
      return undefined;
  }
  return step;
}
