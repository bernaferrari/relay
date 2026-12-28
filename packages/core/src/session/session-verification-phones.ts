import { withLabPhones, type LabLease } from "@relay/qa-lab";
import { throwIfCancelled } from "../execution/control.js";
import { validPhoneCheckpoint, phoneCheckpointMessage, type RecipeStep } from "@relay/protocol";
import {
  currentDurableWorkerInstanceId,
  durableWorkerAssignmentStore,
} from "../durable/durable-worker-assignments.js";
import type { TestJob } from "./session-contract.js";
import { workerResources } from "../target/worker-resources.js";

type Plan = Pick<TestJob, "recipeSnapshot" | "recipeGraph">;

const prefix = "verification-phone:";
const leases = new WeakMap<TestJob, LabLease>();
export function sessionPhoneLease(job: TestJob) {
  return leases.get(job);
}

function collect(
  steps: RecipeStep[],
  keys: Set<string>,
  modes = { operator: false, automated: new Set<string>() },
) {
  for (const step of steps) {
    if (
      step.kind === "pause" &&
      (step.verificationPhone !== undefined || step.labSms !== undefined)
    ) {
      if (!validPhoneCheckpoint(step)) throw Error(phoneCheckpointMessage);
      keys.add(prefix + step.verificationPhone);
      if (step.labSms && step.verificationPhone) modes.automated.add(step.verificationPhone);
      else modes.operator = true;
    }
    if ((step.kind === "act" || step.kind === "evaluate-visual") && step.cached)
      collect(step.cached, keys, modes);
  }
}
function requirements(plan: Plan) {
  const keys = new Set<string>();
  const modes = { operator: false, automated: new Set<string>() };
  if (plan.recipeSnapshot) collect(plan.recipeSnapshot.steps, keys, modes);
  for (const recipe of Object.values(plan.recipeGraph ?? {})) collect(recipe.steps, keys, modes);
  return { keys, modes };
}
export function needsPhoneOperator(plan: Plan) {
  return requirements(plan).modes.operator;
}

/** Keep the broker capability out of job snapshots, manifests and logs.
 * Configured workers coordinate manual receivers through the same queue. */
export async function withSessionPhones(
  job: TestJob,
  execute: () => Promise<void>,
  heartbeat: () => void,
) {
  const { keys, modes } = requirements(job);
  if (!keys.size || (!modes.automated.size && !process.env.RELAY_QA_LAB_WORKER)) return execute();
  await withLabPhones(
    [...keys].map((key) => key.slice(prefix.length)),
    async (lease) => {
      leases.set(job, lease);
      try {
        await execute();
      } finally {
        leases.delete(job);
      }
    },
    {
      requireReady: [...modes.automated],
      checkpoint: () => {
        throwIfCancelled(job.id);
        heartbeat();
      },
      onWait: () => job.logs.push("Waiting for a shared verification phone in the QA lab."),
    },
  );
}

/** Reserve the union up front, including both branches, before an action
 * can request a code. Two tests needing the same pair in opposite orders
 * therefore cannot deadlock. A receiver is independent of the driving target. */
export function verificationResources(plan: Plan) {
  const { keys } = requirements(plan);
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
