import type { RecipeStep } from "@relay/protocol";
import { isActionId } from "../execution/actions.js";
import {
  isString,
  isObject,
  isNumber,
  stepErr,
  PARAMETER_NAME,
  printableUnknown,
} from "./recipe-validation-primitives.js";
import { assertStoredValueIsNotASecret } from "./recipe-validation-secrets.js";

export function parseControlStep(
  raw: Record<string, unknown>,
  kind: string,
  index: number,
): RecipeStep | undefined {
  switch (kind) {
    case "review": {
      if (!isString(raw.capability) || !raw.capability.trim()) {
        throw stepErr(index, "review.capability is required");
      }
      if (!isString(raw.reason) || !raw.reason.trim()) {
        throw stepErr(index, "review.reason is required");
      }
      if (raw.capability.trim().length > 120) {
        throw stepErr(index, "review.capability must be 120 characters or fewer");
      }
      if (raw.reason.trim().length > 500) {
        throw stepErr(index, "review.reason must be 500 characters or fewer");
      }
      return {
        kind: "review",
        capability: raw.capability.trim(),
        reason: raw.reason.trim(),
      };
    }
    case "flow": {
      if (!isString(raw.flow)) throw stepErr(index, "flow requires flow: string (an ActionId)");
      const flow: string = raw.flow;
      if (!isActionId(flow)) {
        throw stepErr(index, `flow references unknown action id: ${printableUnknown(flow)}`);
      }
      return {
        kind: "flow",
        flow,
      };
    }
    case "module": {
      if (!isString(raw.recipeId) || !raw.recipeId.trim())
        throw stepErr(index, "module requires recipeId: string");
      let bindings: Record<string, string> | undefined;
      if (raw.bindings !== undefined) {
        if (!isObject(raw.bindings)) throw stepErr(index, "module.bindings must be a mapping");
        bindings = {};
        for (const [name, value] of Object.entries(raw.bindings)) {
          if (!PARAMETER_NAME.test(name))
            throw stepErr(index, `module.bindings.${name} is invalid`);
          if (!isString(value)) throw stepErr(index, `module.bindings.${name} must be a string`);
          assertStoredValueIsNotASecret(name, value, `step ${index}: module.bindings.${name}`);
          bindings[name] = value;
        }
      }
      return {
        kind: "module",
        recipeId: raw.recipeId,
        ...(bindings && Object.keys(bindings).length ? { bindings } : {}),
      };
    }
    case "branch": {
      if (!isString(raw.input) || !raw.input.trim())
        throw stepErr(index, "branch.input is required");
      if (!["exists", "equals", "not-equals", "contains"].includes(String(raw.operator)))
        throw stepErr(index, "branch.operator is invalid");
      if (!isString(raw.thenRecipeId) || !raw.thenRecipeId.trim())
        throw stepErr(index, "branch.thenRecipeId is required");
      if (raw.elseRecipeId !== undefined && !isString(raw.elseRecipeId))
        throw stepErr(index, "branch.elseRecipeId must be a string");
      if (raw.operator !== "exists" && !isString(raw.expected))
        throw stepErr(index, "branch.expected is required for this operator");
      return {
        kind: "branch",
        input: raw.input,
        operator: raw.operator as "exists" | "equals" | "not-equals" | "contains",
        ...(isString(raw.expected) ? { expected: raw.expected } : {}),
        thenRecipeId: raw.thenRecipeId,
        ...(isString(raw.elseRecipeId) && raw.elseRecipeId.trim()
          ? { elseRecipeId: raw.elseRecipeId }
          : {}),
      };
    }
    case "repeat": {
      if (!isNumber(raw.count) || !Number.isInteger(raw.count) || raw.count < 1 || raw.count > 20)
        throw stepErr(index, "repeat.count must be an integer from 1 to 20");
      if (!isString(raw.recipeId) || !raw.recipeId.trim())
        throw stepErr(index, "repeat.recipeId is required");
      return {
        kind: "repeat",
        count: raw.count,
        recipeId: raw.recipeId,
      };
    }
    case "script": {
      if (!isString(raw.source) || !raw.source.trim())
        throw stepErr(index, "script.source is required");
      if (raw.source.length > 20_000) throw stepErr(index, "script.source is too large");
      return { kind: "script", source: raw.source };
    }
  }
}
