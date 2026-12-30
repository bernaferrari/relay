import type { RecipeStep } from "@relay/protocol";
import {
  isString,
  isNumber,
  stepErr,
  parseTarget,
  parseStepPoint,
  printableUnknown,
  targetHasStrategy,
} from "./recipe-validation-primitives.js";
import {
  parseScrollStep,
  parseRevealStep,
  parseTapRuntimeOptions,
} from "./recipe-validation-support.js";
import { assertSecretFieldText } from "./recipe-validation-secrets.js";

export function parseInteractionStep(
  raw: Record<string, unknown>,
  kind: string,
  index: number,
): RecipeStep | undefined {
  switch (kind) {
    case "tap": {
      const target = parseTarget(raw.target, index, "target");
      if (!targetHasStrategy(target)) {
        throw stepErr(
          index,
          "tap requires target with at least one of identifier/ref/label/text/point",
        );
      }
      if (
        raw.browserExact !== undefined &&
        (raw.browserExact !== true ||
          !target.label?.trim() ||
          Object.keys(target).length !== 1 ||
          raw.gesture ||
          raw.tapCount ||
          raw.fallbackTargets ||
          raw.expectedApp ||
          raw.navigationContract)
      )
        throw stepErr(index, "An exact browser click needs a single label and no fallbacks");
      const tapRuntimeOptions = parseTapRuntimeOptions(raw, index);
      return {
        kind: "tap",
        target,
        ...tapRuntimeOptions,
        ...(raw.browserExact ? { browserExact: true } : {}),
      };
    }
    case "type": {
      if (!isString(raw.text)) throw stepErr(index, "type requires text: string");
      assertSecretFieldText(raw.target, raw.text, `step ${index}: type.text`);
      if (raw.mode !== undefined && raw.mode !== "append" && raw.mode !== "replace") {
        throw stepErr(index, 'type.mode must be "append" or "replace"');
      }
      if (raw.mode === "replace" && raw.target === undefined) {
        throw stepErr(index, "type.target is required when mode is replace");
      }
      return {
        kind: "type",
        text: raw.text,
        ...(raw.target !== undefined ? { target: parseTarget(raw.target, index, "target") } : {}),
        ...(raw.mode !== undefined ? { mode: raw.mode as "append" | "replace" } : {}),
      };
    }
    case "scroll": {
      return parseScrollStep(raw, index);
    }
    case "reveal": {
      return parseRevealStep(raw, index);
    }
    case "swipe": {
      const from = parseStepPoint(raw.from, index, "swipe.from");
      const to = parseStepPoint(raw.to, index, "swipe.to");
      let durationMs: number | undefined;
      if (raw.durationMs !== undefined) {
        if (!isNumber(raw.durationMs)) throw stepErr(index, "swipe.durationMs must be a number");
        if (raw.durationMs < 50 || raw.durationMs > 5000) {
          throw stepErr(index, "swipe.durationMs must be between 50 and 5000");
        }
        durationMs = raw.durationMs;
      }
      return {
        kind: "swipe",
        from,
        to,
        ...(durationMs !== undefined ? { durationMs } : {}),
      };
    }
    case "key": {
      if (raw.key !== "back" && raw.key !== "home" && raw.key !== "recents") {
        throw stepErr(index, 'key requires key: "back" | "home" | "recents"');
      }
      return {
        kind: "key",
        key: raw.key,
      };
    }
    case "sleep": {
      if (!isNumber(raw.ms)) throw stepErr(index, "sleep requires ms: number");
      if (raw.ms < 0) throw stepErr(index, "sleep ms must be >= 0");
      return {
        kind: "sleep",
        ms: raw.ms,
      };
    }
    case "clipboard": {
      if (!["read", "write", "paste", "copy"].includes(String(raw.action)))
        throw stepErr(index, 'clipboard requires action: "read" | "write" | "paste" | "copy"');
      if (raw.action === "write" && !isString(raw.text))
        throw stepErr(index, "clipboard write requires text: string");
      if ((raw.action === "paste" || raw.action === "write") && isString(raw.text)) {
        assertSecretFieldText(raw.target, raw.text, `step ${index}: clipboard.text`);
      }
      const target =
        raw.action === "paste" || raw.action === "copy"
          ? parseTarget(raw.target, index, "target")
          : undefined;
      if (target && !target.identifier && !target.label && !target.text)
        throw stepErr(
          index,
          `clipboard ${printableUnknown(raw.action)} target requires identifier, label, or text`,
        );
      if (raw.expect !== undefined && !isString(raw.expect))
        throw stepErr(index, "clipboard.expect must be a string");
      if (raw.match !== undefined && raw.match !== "exact" && raw.match !== "contains")
        throw stepErr(index, 'clipboard.match must be "exact" | "contains"');
      return {
        kind: "clipboard",
        action: raw.action as "read" | "write" | "paste" | "copy",
        ...(isString(raw.text) ? { text: raw.text } : {}),
        ...(target ? { target } : {}),
        ...(isString(raw.expect) ? { expect: raw.expect } : {}),
        ...(raw.match === "contains" || raw.match === "exact" ? { match: raw.match } : {}),
      };
    }
  }
}
