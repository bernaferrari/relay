import type { RecipeStep } from "../recipes.js";
import { APP_MAP_TEST_INTENT_LIMITS, type UnresolvedTestBinding } from "./test-intent.js";

/** Only these complete, quoted commands are executable. In particular, never
 * infer a click or a passing assertion from part of a longer description. */
const quoted = String.raw`("(?:[^"\\\r\n]|\\.)*")`;
const control = new RegExp(`^(click|hover|press) +${quoted}$`, "iu");
const entry = new RegExp(`^(type|select) +${quoted} +(into|in|from) +${quoted}$`, "iu");
const visible = new RegExp(
  `^(?:check +)?${quoted} +is +visible(?: +within +([1-9][0-9]{0,5})ms)?$`,
  "iu",
);
const keys = [
  "enter",
  "tab",
  "escape",
  "backspace",
  "arrowup",
  "arrowdown",
  "arrowleft",
  "arrowright",
] as const;

function literal(raw: string): string | undefined {
  try {
    const value: string = JSON.parse(raw);
    // Local literals must not turn into recipe variables at execution time.
    if (value.includes("{{") || /[\p{Cc}\p{Cs}]/u.test(value)) return;
    return value;
  } catch {
    return;
  }
}

function label(raw: string): string | undefined {
  const value = literal(raw);
  if (value && value.trim() === value && !value.includes("\\")) return value;
}

export function parseLocalBrowserStep(line: string): RecipeStep | undefined {
  const text = line.trim();
  if (text.length > APP_MAP_TEST_INTENT_LIMITS.maxIntentLength) return;
  const action = control.exec(text);
  if (action) {
    const name = label(action[2]!);
    if (!name) return;
    switch (action[1]!.toLowerCase()) {
      case "click":
        return { kind: "tap", target: { label: name }, browserExact: true };
      case "hover":
        return { kind: "hover", target: { label: name } };
      case "press": {
        const key = keys.find((item) => item === name.toLowerCase());
        return key ? { kind: "press-key", key } : undefined;
      }
    }
  }
  const field = entry.exec(text);
  if (field) {
    const name = label(field[4]!);
    const value = literal(field[2]!);
    if (!name || value === undefined) return;
    const preposition = field[3]!.toLowerCase();
    if (field[1]!.toLowerCase() === "select") {
      if (preposition !== "from" || !value.trim()) return;
      return { kind: "select", target: { label: name }, option: value };
    }
    if (preposition === "from" || /^secret:/iu.test(value)) return;
    return { kind: "type", target: { label: name }, text: value, mode: "replace" };
  }
  const check = visible.exec(text);
  if (!check) return;
  const expected = literal(check[1]!);
  const timeoutMs = check[2] ? Number(check[2]) : 10_000;
  if (!expected?.trim() || timeoutMs > 900_000) return;
  return {
    kind: "expect",
    target: { text: expected },
    condition: "visible",
    browserExact: true,
    timeoutMs,
  };
}

export function localBrowserStepForIntent(kind: "instruction" | "validation", intent: string) {
  const step = parseLocalBrowserStep(intent);
  return step && (kind === "validation") === (step.kind === "expect") ? step : undefined;
}

export function localBrowserBinding() {
  return {
    status: "unresolved",
    fromText: true,
    localBrowser: true,
    reason: "Runs in your browser without a model.",
  } as const satisfies UnresolvedTestBinding;
}

/** Exact drafts keep the author's line breaks, case and quoted whitespace. */
export function localBrowserSteps(goal: string) {
  const steps: { kind: "instruction" | "validation"; intent: string }[] = [];
  for (const raw of goal.split(/\r?\n/u)) {
    const intent = raw.trim();
    if (!intent) continue;
    const step = parseLocalBrowserStep(intent);
    if (!step) return;
    steps.push({ kind: step.kind === "expect" ? "validation" : "instruction", intent });
  }
  return steps.length ? steps : undefined;
}
