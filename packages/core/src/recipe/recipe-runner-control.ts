import {
  captureReviewEnterModule,
  captureReviewEnterRepeat,
  type RecipeStep,
} from "@relay/protocol";
import type { Device } from "../device/device.js";
import { now } from "../collaboration/events.js";
import type { RecipeStepContext } from "./recipe-runner-context.js";
import { runReusableRecipe, type RunRecipeStep } from "./recipe-runner-reusable.js";
import { runVariableScript } from "./recipe-runner-support.js";
import { runAction, isActionId } from "../execution/actions.js";
import { cooperativeCheckpoint } from "../execution/control.js";
import { unknownText } from "../unknown-text.js";

export async function runControlStep(
  device: Device,
  step: Extract<
    RecipeStep,
    { kind: "review" | "flow" | "module" | "branch" | "repeat" | "script" }
  >,
  ctx: RecipeStepContext,
  runStep: RunRecipeStep,
): Promise<void> {
  const { log, job } = ctx;
  switch (step.kind) {
    case "review": {
      if (!job) throw new Error("review: no job to annotate");
      const context = job.operationContext;
      const review = {
        schemaVersion: 1 as const,
        status: "pending" as const,
        capability: step.capability,
        reason: step.reason,
        requestedAt: now(),
        ...(context ? { requestedBy: { id: context.actorId, kind: context.actorKind } } : {}),
      };
      job.review = review;
      job.artifacts.push({ kind: "review-required", capturedAt: review.requestedAt, data: review });
      log(`? needs review · ${step.capability}: ${step.reason}`);
      break;
    }
    case "flow": {
      if (!isActionId(step.flow)) {
        throw new Error(`flow step references unknown action: ${unknownText(step.flow)}`);
      }
      const result = await runAction(device, step.flow, { onLog: log });
      if (!result.ok) throw new Error(result.error);
      break;
    }
    case "module": {
      await runReusableRecipe(
        device,
        step.recipeId,
        { ...ctx, captureReview: captureReviewEnterModule(ctx.captureReview, step.recipeId) },
        runStep,
        step.bindings,
      );
      break;
    }
    case "branch": {
      const key = step.input.replace(/^\{\{\s*|\s*\}\}$/g, "");
      const actual = job?.resolvedInputs[key];
      const matched =
        step.operator === "exists"
          ? actual !== undefined && actual.length > 0
          : step.operator === "equals"
            ? actual === step.expected
            : step.operator === "not-equals"
              ? actual !== step.expected
              : actual?.includes(step.expected ?? "") === true;
      const recipeId = matched ? step.thenRecipeId : step.elseRecipeId;
      job?.artifacts.push({
        kind: "branch-decision",
        capturedAt: now(),
        data: { input: key, operator: step.operator, expected: step.expected, matched, recipeId },
      });
      log(
        `branch: ${matched ? "matched" : "otherwise"}${recipeId ? ` → ${recipeId}` : " → continue"}`,
      );
      if (recipeId) {
        await runReusableRecipe(
          device,
          recipeId,
          { ...ctx, captureReview: captureReviewEnterModule(ctx.captureReview, recipeId) },
          runStep,
        );
      }
      break;
    }
    case "repeat": {
      for (let iteration = 0; iteration < step.count; iteration += 1) {
        await cooperativeCheckpoint(job?.id);
        if (job) job.resolvedInputs.iteration = String(iteration + 1);
        log(`repeat: ${iteration + 1}/${step.count}`);
        await runReusableRecipe(
          device,
          step.recipeId,
          {
            ...ctx,
            captureReview: captureReviewEnterRepeat(ctx.captureReview, step.recipeId, iteration),
          },
          runStep,
        );
      }
      job?.artifacts.push({
        kind: "loop",
        capturedAt: now(),
        data: { recipeId: step.recipeId, count: step.count },
      });
      break;
    }
    case "script": {
      const before = { ...job?.resolvedInputs };
      runVariableScript(step.source, ctx);
      job?.artifacts.push({
        kind: "variable-script",
        capturedAt: now(),
        data: { source: step.source, before, after: { ...job?.resolvedInputs } },
      });
      log("script: variables transformed safely");
      break;
    }
  }
}
