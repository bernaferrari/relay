import { createHash } from "node:crypto";
import type { SnapshotNode } from "../device/device.js";
import { now } from "../collaboration/events.js";
import type { RecipeStepContext } from "./recipe-runner-context.js";
import type { RecipeStep } from "./recipes.js";
import {
  observeScreenIdentity,
  type ObserveScreenIdentityOptions,
} from "../screen/screen-identity.js";

/** Retain the assessed tree before a later failure capture observes a different
 * keyboard/focus state. This records existing proof and performs no device read. */
export function retainScreenMismatch(
  ctx: RecipeStepContext,
  step: Extract<RecipeStep, { kind: "expect-screen" }>,
  observation: {
    nodes?: SnapshotNode[];
    observedAt?: number;
    fingerprint?: string;
  },
  identityOptions: ObserveScreenIdentityOptions,
): void {
  const nodes = observation.nodes;
  if (!nodes?.length) return;
  (ctx.job?.artifacts ?? ctx.artifacts)?.push({
    kind: "ui-tree",
    capturedAt: observation.observedAt ?? now(),
    data: {
      ...(step.id ? { recipeStepId: step.id } : {}),
      phase: "destination-mismatch",
      screenId: step.screenId,
      fingerprint: observation.fingerprint,
      unmaskedFingerprint: observeScreenIdentity(nodes, {
        ...identityOptions,
        ignoreRegions: [],
      }).fingerprint,
      nodesSha256: createHash("sha256").update(JSON.stringify(nodes)).digest("hex"),
      nodes: structuredClone(nodes),
    },
  });
}

/** A screen can inherit the name of the action that opened it. Prefer
 * the single changed label when the recorded and live evidence agree on
 * everything else. Do not report typed field values or guess across variants. */
export function browserLabelMismatch(
  ctx: RecipeStepContext,
  step: Extract<RecipeStep, { kind: "expect-screen" }>,
  nodes: SnapshotNode[] | undefined,
): string | undefined {
  if (step.observations?.length !== 1 || !nodes?.length || ctx.job?.sensitiveInputNames?.length)
    return undefined;
  const labels = (items: readonly SnapshotNode[]) => {
    const byText = new Map<string, string>();
    for (const node of items) {
      if (
        node.visibleToUser === false ||
        !/^(?:button|link|a|h[1-6]|heading|text|p|label|status|alert|tab|menuitem)$/iu.test(
          node.role ?? node.type ?? "",
        )
      )
        continue;
      const label = node.label?.trim();
      if (label && label.length <= 100 && !/[\r\n]/u.test(label))
        byText.set(label.toLowerCase(), label);
    }
    return byText;
  };
  const saved = labels(step.observations[0]!.nodes);
  const live = labels(nodes);
  const missing = [...saved.keys()].filter((label) => !live.has(label));
  const added = [...live.keys()].filter((label) => !saved.has(label));
  if (missing.length !== 1 || added.length !== 1) return undefined;
  let expected = saved.get(missing[0]!)!;
  const observed = live.get(added[0]!)!;
  // Preserve the author's original spelling when a recorded assertion
  // checks this exact label on this same screen.
  for (const recipe of Object.values(ctx.recipeGraph ?? {})) {
    const [source, check] = recipe.steps;
    if (
      source?.kind !== "expect-screen" ||
      source.screenId !== step.screenId ||
      check?.kind !== "expect" ||
      check.condition !== "visible"
    )
      continue;
    const text = check.target.text ?? check.target.label;
    if (text && text.toLowerCase() === missing[0]) {
      expected = text;
      break;
    }
  }
  return `expect: Expected “${expected}”, but saw “${observed}”.`;
}
