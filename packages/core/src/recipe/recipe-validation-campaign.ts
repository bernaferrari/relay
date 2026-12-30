import type { RecipeStep } from "@relay/protocol";
import { assertStoredValueIsNotASecret } from "./recipe-validation-secrets.js";
import {
  isString,
  isNumber,
  isObject,
  stepErr,
  PARAMETER_NAME,
} from "./recipe-validation-primitives.js";

type CampaignCheck = NonNullable<RecipeStep["check"]>;

function checkedText(value: string, field: string, limit: number, index: number) {
  const text = value.trim();
  if (!text || text.length > limit)
    throw stepErr(
      index,
      `check.${field} must be a non-empty string of at most ${limit} characters`,
    );
  return text;
}

function parseRecovery(recovery: NonNullable<CampaignCheck["recovery"]>, index: number) {
  const { groupId, recipeId, transitionId, coldRecipeId } = recovery;
  return {
    ...recovery,
    groupId: checkedText(groupId, "recovery.groupId", 256, index),
    recipeId: checkedText(recipeId, "recovery.recipeId", 512, index),
    ...(transitionId !== undefined
      ? { transitionId: checkedText(transitionId, "recovery.transitionId", 256, index) }
      : {}),
    ...(coldRecipeId !== undefined
      ? { coldRecipeId: checkedText(coldRecipeId, "recovery.coldRecipeId", 512, index) }
      : {}),
  };
}

function parseCleanup(cleanup: NonNullable<CampaignCheck["cleanup"]>, index: number) {
  const recipeId = checkedText(cleanup.recipeId, "cleanup.recipeId", 512, index);
  const terminalScreenId = checkedText(
    cleanup.terminalScreenId,
    "cleanup.terminalScreenId",
    96,
    index,
  );
  for (const [name, value] of Object.entries(cleanup.bindings ?? {})) {
    if (!PARAMETER_NAME.test(name))
      throw stepErr(index, "check.cleanup.bindings must map parameter names to strings");
    assertStoredValueIsNotASecret(name, value, `step ${index}: check.cleanup.bindings.${name}`);
  }
  return { ...cleanup, recipeId, terminalScreenId };
}

function parseDependencies(
  dependencies: NonNullable<CampaignCheck["transitionDependencies"]>,
  index: number,
) {
  return dependencies.map((dependency, offset) => {
    const field = `check.transitionDependencies[${offset}]`;
    const connectionId = dependency.connectionId.trim();
    const originScreenId = dependency.originScreenId.trim();
    const expectedApp = dependency.expectedApp?.trim();
    if (!connectionId) throw stepErr(index, `${field}.connectionId is required`);
    if (!originScreenId) throw stepErr(index, `${field}.originScreenId is required`);
    let destination = dependency.destination;
    if (destination.kind === "screen") {
      const screenId = destination.screenId.trim();
      if (!screenId) throw stepErr(index, `${field}.destination.screenId is required`);
      destination = { kind: "screen", screenId };
    }
    if (expectedApp === "") throw stepErr(index, `${field}.expectedApp must be a non-empty string`);
    return { connectionId, originScreenId, destination, ...(expectedApp ? { expectedApp } : {}) };
  });
}

/** Normalize campaign data only after the recursive protocol schema has checked
 * the shape, including nested destinations and cleanup bindings. */
export function parseCampaignCheck(step: RecipeStep, index: number): CampaignCheck | undefined {
  const { check } = step;
  if (!check) return undefined;
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/u.test(check.id))
    throw stepErr(index, "check.id must use letters, numbers, hyphens, and underscores only");
  const title = checkedText(check.title, "title", 160, index);
  if (step.optional) throw stepErr(index, "check and optional cannot be combined");
  const { warmSourceScreenId, transitionDependencies, recovery, cleanup } = check;
  return {
    id: check.id,
    title,
    ...(recovery ? { recovery: parseRecovery(recovery, index) } : {}),
    ...(transitionDependencies
      ? { transitionDependencies: parseDependencies(transitionDependencies, index) }
      : {}),
    ...(warmSourceScreenId !== undefined
      ? { warmSourceScreenId: checkedText(warmSourceScreenId, "warmSourceScreenId", 96, index) }
      : {}),
    ...(cleanup ? { cleanup: parseCleanup(cleanup, index) } : {}),
  };
}

const EVIDENCE_SURFACES = ["ordinary", "modal", "preview", "confirmation", "dead-end"] as const;

export function parseEvidenceSurface(
  value: unknown,
  index: number,
  field: string,
): (typeof EVIDENCE_SURFACES)[number] | undefined {
  if (value === undefined) return undefined;
  if (
    typeof value !== "string" ||
    !EVIDENCE_SURFACES.includes(value as (typeof EVIDENCE_SURFACES)[number])
  ) {
    throw stepErr(index, `${field} is unsupported`);
  }
  return value as (typeof EVIDENCE_SURFACES)[number];
}

export function parseExpectScreenCampaignFields(
  raw: Record<string, unknown>,
  index: number,
): Pick<
  Extract<RecipeStep, { kind: "expect-screen" }>,
  "returnRequirement" | "repairCheckpoint" | "evidenceSurface" | "destinationSurvey"
> {
  const evidenceSurface = parseEvidenceSurface(
    raw.evidenceSurface,
    index,
    "expect-screen.evidenceSurface",
  );
  let returnRequirement: Extract<RecipeStep, { kind: "expect-screen" }>["returnRequirement"];
  if (raw.returnRequirement !== undefined) {
    if (!isObject(raw.returnRequirement)) {
      throw stepErr(index, "expect-screen.returnRequirement must be an object");
    }
    const requirement = raw.returnRequirement;
    if (
      !isString(requirement.connectionId) ||
      !requirement.connectionId.trim() ||
      !isString(requirement.fromScreenId) ||
      !requirement.fromScreenId.trim() ||
      !isString(requirement.destinationScreenId) ||
      !requirement.destinationScreenId.trim()
    ) {
      throw stepErr(index, "expect-screen.returnRequirement requires connection and endpoint ids");
    }
    returnRequirement = {
      connectionId: requirement.connectionId.trim(),
      fromScreenId: requirement.fromScreenId.trim(),
      destinationScreenId: requirement.destinationScreenId.trim(),
    };
  }
  let repairCheckpoint: Extract<RecipeStep, { kind: "expect-screen" }>["repairCheckpoint"];
  if (raw.repairCheckpoint !== undefined) {
    if (
      !isObject(raw.repairCheckpoint) ||
      !isString(raw.repairCheckpoint.sourceRunId) ||
      !raw.repairCheckpoint.sourceRunId.trim() ||
      !isString(raw.repairCheckpoint.sourceCheckId) ||
      !raw.repairCheckpoint.sourceCheckId.trim() ||
      !isString(raw.repairCheckpoint.sourceInputDigest) ||
      !raw.repairCheckpoint.sourceInputDigest.trim() ||
      (raw.repairCheckpoint.transitionId !== undefined &&
        (!isString(raw.repairCheckpoint.transitionId) || !raw.repairCheckpoint.transitionId.trim()))
    ) {
      throw stepErr(
        index,
        "expect-screen.repairCheckpoint requires source run, check, and input digest",
      );
    }
    repairCheckpoint = {
      sourceRunId: raw.repairCheckpoint.sourceRunId.trim(),
      sourceCheckId: raw.repairCheckpoint.sourceCheckId.trim(),
      sourceInputDigest: raw.repairCheckpoint.sourceInputDigest.trim(),
      ...(isString(raw.repairCheckpoint.transitionId)
        ? { transitionId: raw.repairCheckpoint.transitionId.trim() }
        : {}),
    };
  }
  let destinationSurvey: Extract<RecipeStep, { kind: "expect-screen" }>["destinationSurvey"];
  if (raw.destinationSurvey !== undefined) {
    if (
      !isObject(raw.destinationSurvey) ||
      !isNumber(raw.destinationSurvey.maxScrolls) ||
      !Number.isInteger(raw.destinationSurvey.maxScrolls) ||
      raw.destinationSurvey.maxScrolls < 1 ||
      raw.destinationSurvey.maxScrolls > 12
    ) {
      throw stepErr(
        index,
        "expect-screen.destinationSurvey.maxScrolls must be an integer from 1 to 12",
      );
    }
    destinationSurvey = { maxScrolls: raw.destinationSurvey.maxScrolls };
  }
  return {
    ...(returnRequirement ? { returnRequirement } : {}),
    ...(repairCheckpoint ? { repairCheckpoint } : {}),
    ...(evidenceSurface ? { evidenceSurface } : {}),
    ...(destinationSurvey ? { destinationSurvey } : {}),
  };
}

export function parseTourStops(
  value: unknown,
  includeCapture: boolean,
  index: number,
): NonNullable<Extract<RecipeStep, { kind: "tour" }>["fallbackStops"]> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as {
      label?: unknown;
      identifier?: unknown;
      point?: { x?: unknown; y?: unknown };
      capture?: unknown;
      optional?: unknown;
      evidenceSurface?: unknown;
    };
    const label = typeof row.label === "string" ? row.label.trim() : "";
    if (!label) return [];
    const evidenceSurface = includeCapture
      ? parseEvidenceSurface(row.evidenceSurface, index, "tour.fallbackStops.evidenceSurface")
      : undefined;
    const identifier = typeof row.identifier === "string" ? row.identifier.trim() : "";
    const point =
      row.point && isNumber(row.point.x) && isNumber(row.point.y)
        ? { x: row.point.x, y: row.point.y }
        : undefined;
    return [
      {
        label,
        ...(identifier ? { identifier } : {}),
        ...(point ? { point } : {}),
        ...(includeCapture && row.capture === true ? { capture: true } : {}),
        ...(includeCapture && row.optional === true ? { optional: true } : {}),
        ...(evidenceSurface ? { evidenceSurface } : {}),
      },
    ];
  });
}
