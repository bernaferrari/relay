import type { RecipeStep } from "@relay/protocol";
import type { Device } from "../device/device.js";
import { now } from "../collaboration/events.js";
import type { RecipeStepContext } from "./recipe-runner-context.js";
import { contentAssertionPassed } from "../evaluation/content-assertion-match.js";
import { evaluateSemantic } from "../evaluation/evaluation.js";
import {
  conversationProvenanceFromArtifacts,
  extractCurrentActionAssistantTurn,
  extractJoinedTargetText,
} from "./recipe-extract.js";
import { RecipeAssertionError } from "./recipe-wait-policy.js";
import { readInput } from "./recipe-runner-support.js";
import { runJudgeConsensus } from "./recipe-runner-qa-steps.js";
import {
  observeRecipeResponse,
  requireCurrentActionResponseBoundary,
} from "./recipe-response-observation.js";

export async function runContentStep(
  device: Device,
  step: Extract<RecipeStep, { kind: "extract" | "assert-content" | "evaluate-semantic" }>,
  ctx: RecipeStepContext,
): Promise<void> {
  const { log, job } = ctx;
  switch (step.kind) {
    case "extract": {
      const variables = job?.resolvedInputs ?? ctx.variables;
      if (!variables) throw new Error("extract: no execution context");
      if (step.role === "assistant") await requireCurrentActionResponseBoundary(ctx);
      const observation = await observeRecipeResponse(device, ctx);
      const { nodes } = observation;
      const assistant =
        step.role === "assistant"
          ? extractCurrentActionAssistantTurn(
              nodes,
              step.target,
              ctx.runtime?.responseBoundary,
              Boolean(observation.nativeApplication),
            )
          : undefined;
      const text = assistant?.text ?? extractJoinedTargetText(nodes, step.target);
      variables[step.as] = text;
      (job?.artifacts ?? ctx.artifacts)?.push({
        kind: "conversation-turn",
        capturedAt: now(),
        data: {
          role: step.role ?? "assistant",
          capturedAt: now(),
          source: "accessibility",
          blocks: [{ type: "text", text }],
          variable: step.as,
          ...(assistant
            ? {
                responseId: assistant.responseId,
                initiatingActionId: assistant.initiatingActionId,
                observation: assistant.observation,
                target: assistant.target,
              }
            : {}),
        },
      });
      log(`extract: saved ${step.as} (${text.length} characters)`);
      break;
    }
    case "assert-content": {
      const actual = readInput(ctx, step.input);
      const passed = contentAssertionPassed(actual, step.expected, step.match, step.field);
      const provenance = conversationProvenanceFromArtifacts(job?.artifacts ?? ctx.artifacts);
      (job?.artifacts ?? ctx.artifacts)?.push({
        kind: "content-assertion",
        capturedAt: now(),
        data: {
          input: step.input,
          expected: step.expected,
          match: step.match,
          passed,
          ...provenance,
        },
      });
      if (!passed) {
        throw new RecipeAssertionError(
          `content assertion: ${step.input} did not satisfy ${step.match} ${JSON.stringify(step.expected)}`,
        );
      }
      log(`content assertion: passed (${step.match})`);
      break;
    }
    case "evaluate-semantic": {
      const input = readInput(ctx, step.input);
      await runJudgeConsensus(
        (provider, model) =>
          evaluateSemantic({
            input,
            criteria: step.criteria,
            threshold: step.threshold,
            provider,
            model,
          }),
        step,
        ctx,
        "semantic-evaluation",
        "semantic assertion",
      );
      break;
    }
  }
}
