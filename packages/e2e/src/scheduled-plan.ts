import { fingerprint, rehearsalTarget, type FleetPlan } from "./fleet-plan.js";
import { selectionDigest } from "./fleet-selection.js";
import type { Suite } from "./suite.js";

/** One contract for workers, the live monitor and retrospective audits. */
export function scheduledMismatch(
  plan: FleetPlan,
  suite: Suite,
  start: number,
  digest: unknown,
): "dispatch" | "schedule" | "coverage" | "selection" | undefined {
  if (fingerprint(plan) !== digest) return "dispatch";
  if (
    plan.version !== 1 ||
    plan.target === rehearsalTarget ||
    plan.target !== suite.target ||
    plan.createdAt < start ||
    plan.deadline !== start + suite.periodMinutes * 60000
  )
    return "schedule";
  if (plan.shards.reduce((n, shard) => n + shard.ids.length, 0) < suite.minimumTests)
    return "coverage";
  if (suite.selectionDigest && selectionDigest(plan) !== suite.selectionDigest) return "selection";
}
