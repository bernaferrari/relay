import { phoneCheckpointMessage, recipeStepSchema, type RecipeStep } from "@relay/protocol";
import { parseActuationRecipeStep } from "./recipe-validation-actuation.js";
import { parseCampaignCheck } from "./recipe-validation-campaign.js";
import { parseCheckpointStep } from "./recipe-validation-checkpoint.js";
import { parseControlStep } from "./recipe-validation-control.js";
import { parseDeviceRecipeStep } from "./recipe-validation-device-steps.js";
import { parseInteractionStep } from "./recipe-validation-interaction.js";
import { parseJudgeRecipeStep } from "./recipe-validation-judges.js";
import { parseObservationStep, parseAssertionStep } from "./recipe-validation-observation.js";
import { isObject, isString, stepErr } from "./recipe-validation-primitives.js";
import { isSecretFieldTarget, isSecretReference } from "./recipe-validation-secrets.js";
import { parseStepMetadata } from "./recipe-validation-support.js";
import { parseTourStep } from "./recipe-validation-tour.js";
export { validateRecipeParameters } from "./recipe-validation-support.js";

const stepFamilies = [
  parseInteractionStep,
  parseObservationStep,
  parseAssertionStep,
  parseActuationRecipeStep,
  parseControlStep,
  parseCheckpointStep,
  parseJudgeRecipeStep,
];

function parseStep(raw: unknown, index: number): RecipeStep {
  if (!isObject(raw) || Array.isArray(raw)) throw stepErr(index, "must be an object");
  const kind = raw.kind;
  if (!isString(kind)) throw stepErr(index, "kind is required");

  // Check the original object before normalization can discard an unknown field.
  // Contextual parsers give more specific diagnostics for malformed known fields.
  const contract = recipeStepSchema.safeParse(raw);
  if (!contract.success) {
    const unknown =
      contract.error.issues.find(
        (issue) => issue.code === "unrecognized_keys" && issue.path.length === 0,
      ) ?? contract.error.issues.find((issue) => issue.code === "unrecognized_keys");
    if (unknown?.code === "unrecognized_keys") {
      // Unknown SMS fields can themselves contain a code or a phone number.
      // Retain the public checkpoint diagnostic without echoing untrusted keys.
      if (kind === "pause" && unknown.path[0] === "labSms")
        throw stepErr(index, phoneCheckpointMessage);
      const path = unknown.path.length ? `${[kind, ...unknown.path].join(".")} ` : "";
      throw stepErr(index, `${path}unknown field: ${unknown.keys[0]}`);
    }
  }
  let step: RecipeStep | undefined;
  if (kind === "tour") step = parseTourStep(raw, index, validateRecipeSteps);
  else {
    for (const parse of stepFamilies) {
      step = parse(raw, kind, index);
      if (step) break;
    }
  }
  const metadata = parseStepMetadata(raw, index);
  if (!contract.success) {
    const issue = contract.error.issues[0]!;
    if (issue.path[0] === "kind") throw stepErr(index, `unknown step kind: ${kind}`);
    const path = [kind, ...issue.path].join(".");
    if (issue.code === "invalid_value") {
      const choices = issue.values.map((value) => JSON.stringify(value)).join(" or ");
      throw stepErr(index, `${path} must be ${choices}`);
    }
    throw stepErr(index, `${path} ${issue.message}`);
  }
  step ??= parseDeviceRecipeStep(contract.data, index);
  if (!step) throw stepErr(index, `unknown step kind: ${kind}`);
  if (step.note !== undefined && !step.note.trim()) delete step.note;
  const check = parseCampaignCheck(contract.data, index);
  return { ...step, ...metadata, ...(check ? { check } : {}) };
}

/** Follow the current clipboard value across unrelated steps, including intervening reads. */
export function validateRecipeSteps(steps: unknown): RecipeStep[] {
  if (!Array.isArray(steps)) throw new Error("steps must be an array");
  let plaintextWrite: number | undefined;
  return Array.from(steps, (raw, position) => {
    const index = position + 1;
    const step = parseStep(raw, index);
    if (step.kind === "clipboard") {
      if (step.action === "write")
        plaintextWrite =
          step.text !== undefined && !isSecretReference(step.text) ? index : undefined;
      if (
        step.action === "paste" &&
        plaintextWrite !== undefined &&
        isSecretFieldTarget(step.target)
      ) {
        throw stepErr(
          plaintextWrite,
          "clipboard.text must be a secret reference, not a stored value",
        );
      }
    }
    return step;
  });
}
