import type { RecipeStep, StepTarget } from "@relay/protocol";
import {
  MAX_WAIT_MS,
  isNumber,
  isString,
  parseTarget,
  stepErr,
  targetHasStrategy,
} from "./recipe-validation-primitives.js";
import { parseExpectScreenStep } from "./recipe-validation-expect-screen.js";

function observationTimeout(value: unknown, kind: string, index: number) {
  if (value === undefined) return;
  if (!isNumber(value)) throw stepErr(index, `${kind}.timeoutMs must be a number`);
  if (value < 0) throw stepErr(index, `${kind}.timeoutMs must be >= 0`);
  if (value > MAX_WAIT_MS)
    throw stepErr(index, `${kind}.timeoutMs must be <= ${MAX_WAIT_MS} (15 min)`);
  return value;
}

export function parseObservationStep(
  raw: Record<string, unknown>,
  kind: string,
  index: number,
): RecipeStep | undefined {
  switch (kind) {
    case "wait-for":
    case "expect": {
      const target = parseTarget(raw.target, index, "target");
      if (target.relation)
        throw stepErr(index, `${kind} target cannot use an activation-only semantic relation`);
      if (target.point && !target.identifier && !target.ref && !target.label && !target.text) {
        const reason = kind === "wait-for" ? "waitable" : "checkable";
        throw stepErr(
          index,
          `${kind} target must have identifier/ref/label/text (point-only is not ${reason})`,
        );
      }
      if (!targetHasStrategy(target))
        throw stepErr(index, `${kind} requires target with identifier/ref/label/text`);
      const timeoutMs = observationTimeout(raw.timeoutMs, kind, index);
      const fields = { target, ...(timeoutMs !== undefined ? { timeoutMs } : {}) };
      if (kind === "wait-for") return { kind, ...fields };
      if (raw.condition !== "visible" && raw.condition !== "gone") {
        throw stepErr(index, 'expect requires condition: "visible" | "gone"');
      }
      if (
        raw.browserExact !== undefined &&
        (raw.browserExact !== true ||
          !target.text?.trim() ||
          Object.keys(target).length !== 1 ||
          raw.condition !== "visible")
      )
        throw stepErr(index, "An exact browser check needs one visible text target");
      return {
        kind,
        ...fields,
        condition: raw.condition,
        ...(raw.browserExact ? { browserExact: true } : {}),
      };
    }
    case "wait-response": {
      const target = parseTarget(raw.target, index, "target");
      if (!target.identifier && !target.ref && !target.label && !target.text) {
        throw stepErr(index, "wait-response target requires identifier/ref/label/text");
      }
      const parseOptionalSemanticTarget = (value: unknown, field: string) => {
        if (value === undefined) return undefined;
        const parsed = parseTarget(value, index, field);
        if (!parsed.identifier && !parsed.ref && !parsed.label && !parsed.text) {
          throw stepErr(index, `${field} requires identifier/ref/label/text`);
        }
        return parsed;
      };
      const busyTarget = parseOptionalSemanticTarget(raw.busyTarget, "busyTarget");
      const idleTarget = parseOptionalSemanticTarget(raw.idleTarget, "idleTarget");
      const timeoutMs = raw.timeoutMs;
      const stableForMs = raw.stableForMs;
      if (!isNumber(timeoutMs) && timeoutMs !== undefined)
        throw stepErr(index, "wait-response.timeoutMs must be a number");
      if (timeoutMs !== undefined && (timeoutMs < 1_000 || timeoutMs > MAX_WAIT_MS)) {
        throw stepErr(index, `wait-response.timeoutMs must be between 1000 and ${MAX_WAIT_MS}`);
      }
      if (!isNumber(stableForMs) && stableForMs !== undefined)
        throw stepErr(index, "wait-response.stableForMs must be a number");
      if (stableForMs !== undefined && (stableForMs < 500 || stableForMs > 30_000)) {
        throw stepErr(index, "wait-response.stableForMs must be between 500 and 30000");
      }
      const maxMs = raw.maxMs;
      if (!isNumber(maxMs) && maxMs !== undefined)
        throw stepErr(index, "wait-response.maxMs must be a number");
      if (maxMs !== undefined && (maxMs < 1 || maxMs > MAX_WAIT_MS)) {
        throw stepErr(index, `wait-response.maxMs must be between 1 and ${MAX_WAIT_MS}`);
      }
      return {
        kind: "wait-response",
        target,
        ...(busyTarget ? { busyTarget } : {}),
        ...(idleTarget ? { idleTarget } : {}),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(stableForMs !== undefined ? { stableForMs } : {}),
        ...(maxMs !== undefined ? { maxMs } : {}),
      };
    }
    case "expect-set": {
      let identifierPrefix: string | undefined;
      if (raw.identifierPrefix !== undefined) {
        if (!isString(raw.identifierPrefix)) {
          throw stepErr(index, "expect-set.identifierPrefix must be a string");
        }
        identifierPrefix = raw.identifierPrefix.trim() || undefined;
      }
      let scope: StepTarget | undefined;
      if (raw.scope !== undefined) {
        const parsedScope = parseTarget(raw.scope, index, "expect-set.scope");
        if (
          !parsedScope.identifier &&
          !parsedScope.ref &&
          !parsedScope.label &&
          !parsedScope.text
        ) {
          throw stepErr(index, "expect-set.scope must have identifier, ref, label, or text");
        }
        scope = parsedScope;
      }
      if (!identifierPrefix && !scope) {
        throw stepErr(index, "expect-set requires identifierPrefix or scope");
      }
      if (
        !Array.isArray(raw.labels) ||
        raw.labels.length < 1 ||
        raw.labels.length > 64 ||
        !raw.labels.every((label) => isString(label) && label.trim().length > 0)
      ) {
        throw stepErr(index, "expect-set.labels must contain 1 to 64 non-empty labels");
      }
      const labels = raw.labels.map((label) => label.trim());
      if (new Set(labels.map((label) => label.toLocaleLowerCase())).size !== labels.length) {
        throw stepErr(index, "expect-set.labels must be unique");
      }
      const timeoutMs = observationTimeout(raw.timeoutMs, kind, index);
      let extras: "forbid" | "allow" | undefined;
      if (raw.extras !== undefined) {
        if (raw.extras !== "forbid" && raw.extras !== "allow") {
          throw stepErr(index, 'expect-set.extras must be "forbid" or "allow"');
        }
        extras = raw.extras;
      }
      return {
        kind: "expect-set",
        ...(identifierPrefix ? { identifierPrefix } : {}),
        ...(scope ? { scope } : {}),
        labels,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
        ...(extras ? { extras } : {}),
      };
    }
    case "expect-screen": {
      return parseExpectScreenStep(raw, index);
    }
  }
}
export function parseAssertionStep(
  raw: Record<string, unknown>,
  kind: string,
  index: number,
): RecipeStep | undefined {
  switch (kind) {
    case "extract": {
      if (!isString(raw.as) || !/^[a-zA-Z_][a-zA-Z0-9_.-]*$/.test(raw.as)) {
        throw stepErr(index, "extract.as must be a valid variable name");
      }
      const target = parseTarget(raw.target, index, "target");
      if (!target.identifier && !target.ref && !target.label && !target.text) {
        throw stepErr(index, "extract target requires identifier/ref/label/text");
      }
      if (
        raw.role !== undefined &&
        raw.role !== "user" &&
        raw.role !== "assistant" &&
        raw.role !== "system"
      ) {
        throw stepErr(index, 'extract.role must be "user" | "assistant" | "system"');
      }
      return {
        kind: "extract",
        as: raw.as,
        target,
        ...(raw.role ? { role: raw.role } : {}),
      };
    }
    case "assert-content": {
      if (!isString(raw.input) || !raw.input.trim())
        throw stepErr(index, "assert-content.input is required");
      if (!isString(raw.expected)) throw stepErr(index, "assert-content.expected must be a string");
      if (
        !["exact", "equals", "contains", "not-contains", "number-equals", "field"].includes(
          String(raw.match),
        )
      ) {
        throw stepErr(
          index,
          'assert-content.match must be "exact" | "equals" | "contains" | "not-contains" | "number-equals" | "field"',
        );
      }
      if (raw.match === "field" && (!isString(raw.field) || !raw.field.trim())) {
        throw stepErr(index, "assert-content.field is required when match is field");
      }
      return {
        kind: "assert-content",
        input: raw.input,
        expected: raw.expected,
        match: raw.match as
          | "exact"
          | "equals"
          | "contains"
          | "not-contains"
          | "number-equals"
          | "field",
        ...(isString(raw.field) && raw.field.trim() ? { field: raw.field.trim() } : {}),
      };
    }
    case "assert-layout": {
      if (raw.relation !== "non-overlap") {
        throw stepErr(index, 'assert-layout.relation must be "non-overlap"');
      }
      const parseLayoutTarget = (value: unknown, field: string): StepTarget => {
        const target = parseTarget(value, index, field);
        if (target.relation) {
          throw stepErr(index, `assert-layout.${field} cannot use an activation-only relation`);
        }
        if (!target.identifier && !target.ref && !target.label && !target.text) {
          throw stepErr(index, `assert-layout.${field} requires identifier/ref/label/text`);
        }
        return target;
      };
      const first = parseLayoutTarget(raw.first, "first");
      const second = parseLayoutTarget(raw.second, "second");
      const timeoutMs = observationTimeout(raw.timeoutMs, kind, index);
      return {
        kind: "assert-layout",
        relation: "non-overlap",
        first,
        second,
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      };
    }
  }
}
