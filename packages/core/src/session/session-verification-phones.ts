import { validPhoneCheckpoint, phoneCheckpointMessage, type RecipeStep } from "@relay/protocol";
import {
  currentDurableWorkerInstanceId,
  durableWorkerAssignmentStore,
} from "../durable/durable-worker-assignments.js";
import type { TestJob } from "./session-contract.js";
import { workerResources } from "../target/worker-resources.js";

type Plan = Pick<TestJob, "recipeSnapshot" | "recipeGraph">;

function collect(steps: RecipeStep[], keys: Set<string>) {
  for (const step of steps) {
    if (step.kind === "pause" && step.verificationPhone !== undefined) {
      if (!validPhoneCheckpoint(step)) throw Error(phoneCheckpointMessage);
      keys.add("verification-phone:" + step.verificationPhone);
    }
    if ((step.kind === "act" || step.kind === "evaluate-visual") && step.cached)
      collect(step.cached, keys);
  }
}

/** Reserve the union up front, including both branches, before an action
 * can request a code. Two tests needing the same pair in opposite orders
 * therefore cannot deadlock. A receiver is independent of the driving target. */
export function verificationResources(plan: Plan) {
  const keys = new Set<string>();
  if (plan.recipeSnapshot) collect(plan.recipeSnapshot.steps, keys);
  for (const recipe of Object.values(plan.recipeGraph ?? {})) collect(recipe.steps, keys);
  return workerResources([...keys]);
}

export function usesVerificationPhone(plan: Plan): boolean {
  return Boolean(verificationResources(plan).exclusiveResources?.length);
}

/** A late-loaded module or altered snapshot cannot acquire a phone halfway
 * through a run. Check the actual worker claim before executing its steps. */
export function requireVerificationPhones(
  job: Pick<TestJob, "id"> | undefined,
  steps: RecipeStep[],
) {
  const keys = new Set<string>();
  collect(steps, keys);
  if (!keys.size) return;
  const row = job && durableWorkerAssignmentStore().get(job.id);
  if (
    !row ||
    row.status !== "running" ||
    row.execution?.workerInstanceId !== currentDurableWorkerInstanceId() ||
    [...keys].some((key) => !row.lane.exclusiveResources?.includes(key))
  ) {
    throw Error(
      "The verification phone was not reserved. Refresh the saved test and start a new run.",
    );
  }
}
