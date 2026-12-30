import assert from "node:assert/strict";
import test from "node:test";
import type { TestJob } from "./session-contract.js";
import { campaignFailure } from "./session-job-support.js";
import { classifyJobError } from "../run/report.js";
import { classifyRunOutcome } from "../run/outcomes.js";
import { RecipeAssertionError } from "../recipe/recipe-wait-policy.js";
import {
  runCampaignCheck,
  finalizeDeferredCampaignChecks,
} from "../recipe/recipe-runner-campaign-checks.js";
import type { RecipeStepContext } from "../recipe/recipe-runner-context.js";
import type { Device } from "../device/device.js";

test("a deferred campaign failure carries its cause past the artifact and session summary", async () => {
  const job = { id: "test", artifacts: [] } as unknown as TestJob;
  const ctx: RecipeStepContext = { job, runtime: {}, log: () => {} };
  await runCampaignCheck(
    {} as Device,
    {
      kind: "module",
      recipeId: "child",
      check: {
        id: "check",
        title: "device disconnected",
        recovery: { groupId: "flow", recipeId: "retry" },
      },
    },
    ctx,
    async () => {
      throw new RecipeAssertionError("account missing");
    },
  );
  finalizeDeferredCampaignChecks(ctx);
  const failure = campaignFailure(job);
  assert.ok(failure);
  assert.equal(classifyJobError(failure.message, failure), "ACTION_FAILED");
  assert.deepEqual(classifyRunOutcome({ status: "error", error: failure.message }, failure), {
    outcome: "product-failure",
    failureCategory: "deterministic-assertion",
  });
});
