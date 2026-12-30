import type { RecipeStep } from "@relay/protocol";
import { isNumber, isObject, isString, stepErr } from "./recipe-validation-primitives.js";
import { parseTourRuntimeOptions } from "./recipe-validation-support.js";
import { parseTourStops } from "./recipe-validation-campaign.js";

export function parseTourStep(
  raw: Record<string, unknown>,
  index: number,
  validateRecipeSteps: (steps: unknown) => RecipeStep[],
): RecipeStep {
  if (raw.depth !== undefined && (!isNumber(raw.depth) || raw.depth < 0 || raw.depth > 3)) {
    throw stepErr(index, "tour.depth must be 0–3");
  }
  if (raw.maxStops !== undefined && (!isNumber(raw.maxStops) || raw.maxStops < 1)) {
    throw stepErr(index, "tour.maxStops must be a positive number");
  }
  const fallbackStops = parseTourStops(raw.fallbackStops, true, index);
  const landmarkStops = parseTourStops(raw.landmarkStops, false, index);
  const originScreenId =
    isString(raw.originScreenId) && raw.originScreenId.trim()
      ? raw.originScreenId.trim()
      : undefined;
  const originTitle =
    isString(raw.originTitle) && raw.originTitle.trim() ? raw.originTitle.trim() : undefined;
  if (
    raw.originFingerprint !== undefined &&
    (!isString(raw.originFingerprint) || !/^[a-f0-9]{64}$/u.test(raw.originFingerprint))
  ) {
    throw stepErr(index, "tour.originFingerprint must be a SHA-256 fingerprint");
  }
  if (
    raw.originAliases !== undefined &&
    (!Array.isArray(raw.originAliases) ||
      raw.originAliases.length > 256 ||
      !raw.originAliases.every((alias) => isString(alias) && /^[a-f0-9]{64}$/u.test(alias)))
  ) {
    throw stepErr(index, "tour.originAliases must be SHA-256 fingerprints");
  }
  if (
    raw.originObservations !== undefined &&
    (!Array.isArray(raw.originObservations) ||
      raw.originObservations.length > 256 ||
      !raw.originObservations.every(
        (observation) =>
          isObject(observation) &&
          isString(observation.fingerprint) &&
          /^[a-f0-9]{64}$/u.test(observation.fingerprint) &&
          Array.isArray(observation.nodes) &&
          Array.isArray(observation.volatileSignals),
      ))
  ) {
    throw stepErr(index, "tour.originObservations must be semantic observations");
  }
  if (
    raw.preludeStartFingerprint !== undefined &&
    (!isString(raw.preludeStartFingerprint) || !/^[a-f0-9]{64}$/u.test(raw.preludeStartFingerprint))
  ) {
    throw stepErr(index, "tour.preludeStartFingerprint must be a SHA-256 fingerprint");
  }
  if (
    raw.preludeStartAliases !== undefined &&
    (!Array.isArray(raw.preludeStartAliases) ||
      raw.preludeStartAliases.length > 256 ||
      !raw.preludeStartAliases.every((alias) => isString(alias) && /^[a-f0-9]{64}$/u.test(alias)))
  ) {
    throw stepErr(index, "tour.preludeStartAliases must be SHA-256 fingerprints");
  }
  let preludeSteps: Extract<RecipeStep, { kind: "tap" | "key" | "swipe" | "scroll" }>[] | undefined;
  if (raw.preludeSteps !== undefined) {
    if (!Array.isArray(raw.preludeSteps) || raw.preludeSteps.length > 16) {
      throw stepErr(index, "tour.preludeSteps must contain at most 16 steps");
    }
    const parsed = validateRecipeSteps(raw.preludeSteps);
    for (const [offset, item] of parsed.entries()) {
      if (
        item.kind !== "tap" &&
        item.kind !== "key" &&
        item.kind !== "swipe" &&
        item.kind !== "scroll"
      ) {
        throw stepErr(index, `tour.preludeSteps[${offset}] must be tap, key, swipe, or scroll`);
      }
    }
    preludeSteps = parsed as Extract<RecipeStep, { kind: "tap" | "key" | "swipe" | "scroll" }>[];
  }
  const tourRuntimeOptions = parseTourRuntimeOptions(raw, index);
  return {
    kind: "tour",
    ...(raw.mappedStopsOnly === true ? { mappedStopsOnly: true } : {}),
    ...(isNumber(raw.depth) ? { depth: raw.depth } : {}),
    ...(raw.screenshot === false ? { screenshot: false } : {}),
    ...(raw.screenshot === true ? { screenshot: true } : {}),
    ...(raw.captureOrigin === true ? { captureOrigin: true } : {}),
    ...(raw.originVerifiedBySetup === true ? { originVerifiedBySetup: true } : {}),
    ...(isNumber(raw.maxStops) ? { maxStops: raw.maxStops } : {}),
    ...(raw.excludeLanguageRows === true ? { excludeLanguageRows: true } : {}),
    ...(originScreenId ? { originScreenId } : {}),
    ...(originTitle ? { originTitle } : {}),
    ...(isString(raw.originFingerprint) ? { originFingerprint: raw.originFingerprint } : {}),
    ...(Array.isArray(raw.originAliases) && raw.originAliases.length
      ? { originAliases: raw.originAliases }
      : {}),
    ...(raw.originObservations?.length
      ? {
          originObservations: structuredClone(raw.originObservations) as Extract<
            RecipeStep,
            { kind: "tour" }
          >["originObservations"],
        }
      : {}),
    ...(isString(raw.preludeStartFingerprint)
      ? { preludeStartFingerprint: raw.preludeStartFingerprint }
      : {}),
    ...(Array.isArray(raw.preludeStartAliases) && raw.preludeStartAliases.length
      ? { preludeStartAliases: raw.preludeStartAliases }
      : {}),
    ...(preludeSteps?.length ? { preludeSteps } : {}),
    ...(fallbackStops.length ? { fallbackStops } : {}),
    ...(landmarkStops.length ? { landmarkStops } : {}),
    ...tourRuntimeOptions,
  };
}
