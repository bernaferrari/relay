import { isEditableGoalControl } from "@relay/core/goal-observation";
import { resolveActiveRelayModelProvider, resolveRelayTaskModel } from "@relay/core/model-provider";
import type {
  CompactGoalObservation,
  GoalSessionAction,
  GoalSessionRecord,
  ModelDecisionRecord,
} from "@relay/protocol";
import {
  choiceAnswer,
  fillCandidate,
  interactionFor,
  safeCandidate,
  stop,
  systemCandidate,
} from "./goal-session-support.js";

/** Only reference names and observed candidates cross the model boundary. */
export function goalDecisionRequest(
  record: GoalSessionRecord,
  observation: CompactGoalObservation,
) {
  const tapCandidates = observation.candidates.filter(
    (candidate) => safeCandidate(observation, candidate.id) !== undefined,
  );
  const taskValues = record.values ?? {};
  const valueRefs = Object.keys(taskValues).filter((key) => taskValues[key] !== undefined);
  const fillCandidates = valueRefs.length
    ? observation.candidates.filter(
        (candidate) => fillCandidate(observation, candidate.id) !== undefined,
      )
    : [];
  const systemCandidates = observation.candidates.filter(
    (candidate) => systemCandidate(observation, candidate.id) !== undefined,
  );
  const criteria: Record<string, string | null> = {
    none: "No safe action should be executed from this observation.",
    ...Object.fromEntries(
      tapCandidates.map((candidate) => [
        candidate.id,
        `Tap ${candidate.label ?? candidate.text ?? candidate.role ?? "control"} (${candidate.id})`,
      ]),
    ),
    ...Object.fromEntries(
      fillCandidates.map((candidate) => [
        candidate.id,
        `Fill ${candidate.label ?? candidate.role ?? "field"} (${candidate.id}) using one provided value`,
      ]),
    ),
    ...Object.fromEntries(
      systemCandidates.map((candidate) => [
        candidate.id,
        `${candidate.label ?? candidate.id} (${candidate.id})`,
      ]),
    ),
  };
  const modelResolution = resolveActiveRelayModelProvider();
  const requestProvider = modelResolution.provider ?? "openrouter";
  return {
    schemaVersion: 1 as const,
    provider: requestProvider,
    model: record.model ?? resolveRelayTaskModel("decision", requestProvider, process.env) ?? "",
    state: observation,
    observationDigest: observation.observationDigest,
    evidenceRefs: record.observations.at(-1)?.evidenceRefs,
    questions: {
      progress: {
        type: "choice" as const,
        instructions:
          "Classify only what is supported by the current observation: complete if the goal is visibly achieved; continue if one safe control should be tried; blocked if the goal cannot proceed; uncertain if the evidence is insufficient.",
        criteria: {
          complete: "The stated goal is visibly achieved.",
          continue: "One safe control may advance the goal.",
          blocked: "The goal cannot proceed from this screen.",
          uncertain: "Evidence is insufficient to choose safely.",
        },
      },
      next_action: {
        type: "choice" as const,
        instructions:
          "Choose one control from this exact observation, or none. Never invent a selector, type text, run code, or use a credential.",
        criteria,
      },
      ...(fillCandidates.length > 0
        ? {
            value_ref: {
              type: "choice" as const,
              instructions:
                "If the next action fills a field, choose which provided value reference to use; otherwise none.",
              criteria: {
                none: "No value is needed for the selected action.",
                ...Object.fromEntries(
                  Object.keys(record.values ?? {}).map((key) => [
                    key,
                    `Use the provided task value "${key}".`,
                  ]),
                ),
              },
            },
          }
        : {}),
    },
  };
}

type Resolution =
  | { stopped: GoalSessionRecord }
  | {
      candidate: CompactGoalObservation["candidates"][number];
      interaction: GoalSessionAction["interaction"];
    };

export function resolveGoalDecision(
  record: GoalSessionRecord,
  observation: CompactGoalObservation,
  decision: ModelDecisionRecord,
  now: () => number,
): Resolution {
  // A decision is bound to the exact observation it judged. If the
  // provider returns one stamped with a different digest, it did not judge
  // this observation and can never authorize input against it.
  if (decision.status === "ok" && decision.observationDigest !== observation.observationDigest) {
    return {
      stopped: stop(
        record,
        "blocked",
        "action-rejected",
        "The provider decision was bound to a different observation; it cannot authorize input.",
        now(),
      ),
    };
  }
  if (decision.status !== "ok") {
    const code = decision.status === "invalid" ? "provider-invalid" : "provider-unavailable";
    return {
      stopped: stop(
        record,
        "blocked",
        code,
        decision.error?.message ?? "The model provider did not return a usable decision.",
        now(),
      ),
    };
  }
  const progress = choiceAnswer(decision, "progress")?.choice;
  if (progress === "complete") {
    return {
      stopped: stop(
        record,
        "completed",
        "goal-achieved",
        "The model suggested completion from the current observation; no stronger deterministic verifier was supplied.",
        now(),
      ),
    };
  }
  if (progress === "blocked" || progress === "uncertain") {
    return {
      stopped: stop(
        record,
        progress === "uncertain" ? "uncertain" : "blocked",
        "no-action",
        progress === "uncertain"
          ? "The model could not establish a safe next action from the current evidence."
          : "The model judged that the goal cannot proceed from the current observation.",
        now(),
      ),
    };
  }
  if (progress !== "continue") {
    return {
      stopped: stop(
        record,
        "blocked",
        "provider-invalid",
        "The provider did not explicitly authorize continuing from this observation.",
        now(),
      ),
    };
  }
  const candidateId = choiceAnswer(decision, "next_action")?.choice;
  if (!candidateId || candidateId === "none") {
    return {
      stopped: stop(record, "blocked", "no-action", "No safe next action was selected.", now()),
    };
  }
  const candidate =
    safeCandidate(observation, candidateId) ??
    fillCandidate(observation, candidateId) ??
    systemCandidate(observation, candidateId);
  if (!candidate) {
    return {
      stopped: stop(
        record,
        "blocked",
        "action-rejected",
        "The selected control was not authorized by the current observation.",
        now(),
      ),
    };
  }
  const taskValues = record.values ?? {};
  const availableValueRefs = Object.keys(taskValues);
  let interaction: GoalSessionAction["interaction"];
  if (
    candidate.kind === "control" &&
    isEditableGoalControl(candidate.role, candidate.target.identifier)
  ) {
    const valueRef = choiceAnswer(decision, "value_ref")?.choice;
    const value = valueRef ? taskValues[valueRef] : undefined;
    if (typeof value !== "string" || !value) {
      return {
        stopped: stop(
          record,
          "blocked",
          "needs-input",
          `The selected field needs a task value. Provide one of [${availableValueRefs.join(", ") || "no values configured"}] and resume.`,
          now(),
        ),
      };
    }
    interaction = {
      kind: "fill",
      target: { ...candidate.target },
      value,
      mode: "replace",
    };
  } else if (candidate.id === "sys-back") {
    interaction = { kind: "key", key: "back" };
  } else if (candidate.id === "sys-wait") {
    interaction = { kind: "wait", ms: 1_500 };
  } else if (candidate.id === "sys-capture") {
    interaction = { kind: "capture", label: "capture" };
  } else if (candidate.kind === "scroll" && candidate.target.point) {
    const point = candidate.target.point;
    const down = candidate.id === "sys-scroll-down";
    interaction = {
      kind: "swipe",
      from: { x: point.x, y: point.y },
      to: { x: point.x, y: Math.max(0, point.y + (down ? 400 : -400)) },
    };
  } else {
    interaction = interactionFor({
      target: candidate.target,
      platform: record.target.platform,
    });
  }

  return { candidate, interaction };
}
