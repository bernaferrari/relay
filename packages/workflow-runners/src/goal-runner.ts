import { randomUUID } from "node:crypto";
import { compactGoalObservation } from "@relay/core/goal-observation";
import {
  createModelDecisionProvider,
  type ModelDecisionProvider,
} from "@relay/core/model-decision-provider";
import { goalDecisionRequest, resolveGoalDecision } from "./goal-decision.js";
import type {
  CompactGoalObservation,
  GoalSessionAction,
  GoalSessionRecord,
  GoalSessionResult,
  GoalSessionStartInput,
  ModelDecisionRecord,
} from "@relay/protocol";
import { GOAL_SESSION_MAX_ACTIONS, GOAL_SESSION_SCHEMA_VERSION } from "@relay/protocol";
import { runGoalReproduction } from "./goal-reproduction-runner.js";
import {
  assertSessionId,
  boundedBudget,
  boundedGoal,
  createFileStore,
  currentBrowserFrame,
  dispatchGoalAction,
  evidenceRefs,
  isOutcomeUnknown,
  isProvablePreDispatchRejection,
  normalizeError,
  observationCapabilities,
  observationSignals,
  recentActions,
  resolveTarget,
  result,
  stop,
  MAX_EVIDENCE_REFS,
} from "./goal-session-support.js";
import type { BrowserFrameBinding, GoalSessionStore } from "./goal-session-support.js";
export type { GoalSessionStore } from "./goal-session-support.js";
import type { RelayOperationPort } from "@relay/workflows/operation-port";

export type GoalSessionRunnerOptions = {
  operations: RelayOperationPort;
  decisionProvider?: ModelDecisionProvider;
  store?: GoalSessionStore;
  now?: () => number;
  id?: () => string;
  signal?: AbortSignal;
};

export type GoalSessionCallOptions = {
  signal?: AbortSignal;
};

export type GoalSessionRunner = {
  start(input: GoalSessionStartInput, call?: GoalSessionCallOptions): Promise<GoalSessionResult>;
  resume(sessionId: string, call?: GoalSessionCallOptions): Promise<GoalSessionResult>;
  reproduce(sessionId: string, call?: GoalSessionCallOptions): Promise<GoalSessionResult>;
  /** Private execution data, only for recording a confirmed promotion. */
  readForPromotion(
    sessionId: string,
  ): Promise<Pick<GoalSessionRecord, "id" | "goal" | "target" | "reproduction">>;
  inspect(sessionId: string): Promise<GoalSessionRecord & { valueRefs?: string[] }>;
  cancel(sessionId: string): Promise<GoalSessionRecord>;
};

function inspectedAction(action: GoalSessionAction): GoalSessionAction {
  if (action.interaction.kind !== "fill") return action;
  return { ...action, interaction: { ...action.interaction, value: "[redacted]" } };
}

export function createGoalSessionRunner(options: GoalSessionRunnerOptions): GoalSessionRunner {
  const store = options.store ?? createFileStore();
  const now = options.now ?? Date.now;
  const id = options.id ?? randomUUID;
  const locks = new Map<string, Promise<GoalSessionResult>>();
  const cancelRequested = new Set<string>();

  const persist = async (record: GoalSessionRecord): Promise<void> => {
    await store.save({ ...record, updatedAt: now() });
  };

  const run = (starting: GoalSessionRecord, signal?: AbortSignal) =>
    executeGoalSession({ options, store, now, persist, cancelRequested }, starting, signal);
  const exclusive = (sessionId: string, operation: () => Promise<GoalSessionResult>) => {
    const previous = locks.get(sessionId) ?? Promise.resolve();
    const next = previous.then(operation, operation);
    locks.set(sessionId, next);
    const release = () => {
      if (locks.get(sessionId) !== next) return;
      locks.delete(sessionId);
      cancelRequested.delete(sessionId);
    };
    void next.then(release, release);
    return next;
  };

  return {
    async start(input, call) {
      const sessionId = input.sessionId ?? id();
      assertSessionId(sessionId);
      const goal = boundedGoal(input.goal);
      const budget = boundedBudget(input);
      const resolved = await resolveTarget(options.operations, input, sessionId);
      const at = now();
      const record: GoalSessionRecord = {
        schemaVersion: GOAL_SESSION_SCHEMA_VERSION,
        id: sessionId,
        goal,
        target: resolved.target,
        budget,
        ...(resolved.laneId ? { laneId: resolved.laneId } : {}),
        ...(input.model?.trim() ? { model: input.model.trim() } : {}),
        ...(input.values && Object.keys(input.values).length > 0 ? { values: input.values } : {}),
        status: "running",
        step: 0,
        createdAt: at,
        updatedAt: at,
        observations: [],
        actions: [],
        findings: [],
      };
      await store.save(record);
      return exclusive(sessionId, () => run(record, call?.signal));
    },
    async resume(sessionId, call) {
      assertSessionId(sessionId);
      const record = await store.load(sessionId);
      if (!record) throw new TypeError(`Goal session ${sessionId} was not found.`);
      return exclusive(sessionId, async () => {
        const current = (await store.load(sessionId)) ?? record;
        const awaitingExplicitReview =
          current.stopReason?.code === "action-uncertain" ||
          current.stopReason?.code === "resume-review-required";
        if (current.pendingAction !== undefined && !awaitingExplicitReview) {
          return run(current, call?.signal);
        }
        if (current.status !== "running" && !awaitingExplicitReview) return result(current);

        // An explicit resume is the human review boundary for an uncertain
        // mutation. Preserve the original action and finding as evidence, but
        // clear only the replay fence so the next run captures the current
        // target and chooses from fresh evidence. The uncertain mutation is
        // never dispatched again.
        const resumed = awaitingExplicitReview
          ? {
              ...current,
              status: "running" as const,
              pendingAction: undefined,
              stopReason: undefined,
              updatedAt: now(),
            }
          : current;
        if (resumed !== current) await persist(resumed);
        return run(resumed, call?.signal);
      });
    },
    async reproduce(sessionId, call) {
      assertSessionId(sessionId);
      const record = await store.load(sessionId);
      if (!record) throw new TypeError(`Goal session ${sessionId} was not found.`);
      return exclusive(sessionId, async () =>
        runGoalReproduction({
          record: (await store.load(sessionId)) ?? record,
          operations: options.operations,
          now,
          persist,
          signal: call?.signal,
        }),
      );
    },
    async readForPromotion(sessionId) {
      assertSessionId(sessionId);
      const record = await store.load(sessionId);
      if (!record) throw new TypeError(`Goal session ${sessionId} was not found.`);
      const { id, goal, target, reproduction } = record;
      return { id, goal, target, reproduction };
    },
    async inspect(sessionId) {
      assertSessionId(sessionId);
      const record = await store.load(sessionId);
      if (!record) throw new TypeError(`Goal session ${sessionId} was not found.`);
      // Inspect is an observation surface: task values never leave the store.
      const { values: _values, ...safe } = record;
      return {
        ...safe,
        actions: record.actions.map(inspectedAction),
        ...(record.reproduction
          ? {
              reproduction: {
                ...record.reproduction,
                actions: record.reproduction.actions.map(inspectedAction),
              },
            }
          : {}),
        ...(record.values ? { valueRefs: Object.keys(record.values) } : {}),
      };
    },
    async cancel(sessionId) {
      assertSessionId(sessionId);
      const record = await store.load(sessionId);
      if (!record) throw new TypeError(`Goal session ${sessionId} was not found.`);
      if (record.status !== "running") return record;
      if (record.pendingAction) {
        throw new TypeError(
          "The goal session has an unresolved in-flight mutation. Review the target before cancelling.",
        );
      }
      if (locks.has(sessionId)) {
        // The loop checks this flag at its next checkpoint (before any
        // mutation) and persists the cancelled terminal record itself.
        cancelRequested.add(sessionId);
        return record;
      }
      const cancelled = stop(
        record,
        "cancelled",
        "cancelled",
        "The goal session was cancelled while not executing in this process.",
        now(),
      );
      await persist(cancelled);
      return cancelled;
    },
  };
}

type GoalExecution = {
  options: GoalSessionRunnerOptions;
  store: GoalSessionStore;
  now: () => number;
  persist: (record: GoalSessionRecord) => Promise<void>;
  cancelRequested: ReadonlySet<string>;
};

async function executeGoalSession(
  { options, store, now, persist, cancelRequested }: GoalExecution,
  starting: GoalSessionRecord,
  callSignal?: AbortSignal,
): Promise<GoalSessionResult> {
  // A different session can capture a browser frame while this one awaits a decision.
  let browserFrame: BrowserFrameBinding | undefined;
  const capture = async (record: GoalSessionRecord): Promise<CompactGoalObservation> => {
    const observation = await options.operations.invoke("target.observation.capture", {
      serial: record.target.targetId,
    });
    if (record.target.platform === "browser") {
      browserFrame = await currentBrowserFrame(options.operations, record.target.targetId);
    }
    const compact = compactGoalObservation({
      goal: record.goal,
      sessionId: record.id,
      targetId: record.target.targetId,
      platform: record.target.platform,
      app: observation.foregroundApp,
      ...(record.target.runtimeSessionId
        ? { runtimeSessionId: record.target.runtimeSessionId }
        : {}),
      observation,
      recentActions: recentActions(record),
      signals: observationSignals(observation),
      capabilities: observationCapabilities(observation),
      missingEvidence: [
        ...(observation.pixels.status === "captured" ? [] : ["pixels"]),
        ...(observation.semantics.status === "current" ? [] : ["current semantics"]),
      ],
    });
    const refs = evidenceRefs(record.id, observation, compact.observationDigest);
    const next: GoalSessionRecord = {
      ...record,
      lastObservation: compact,
      observations: [
        ...record.observations,
        {
          step: record.step,
          observationDigest: compact.observationDigest,
          capturedAt: observation.capturedAt,
          evidenceRefs: refs,
        },
      ].slice(-GOAL_SESSION_MAX_ACTIONS),
      updatedAt: now(),
    };
    await store.save(next);
    return compact;
  };

  // Loop-level cancellation checks; the provider call itself is bounded by
  // its own retry/timeout policy.
  const signal = callSignal ?? options.signal;
  const provider = options.decisionProvider ?? createModelDecisionProvider();
  let record = starting;
  if (record.pendingAction) {
    record = stop(
      record,
      "uncertain",
      "resume-review-required",
      "A mutation was recorded as intended before the worker stopped. Review the target before resuming; Relay will not replay it.",
      now(),
    );
    await persist(record);
    return result(record);
  }
  if (record.status !== "running") return result(record);

  let observation: CompactGoalObservation;
  try {
    observation = await capture(record);
    record = (await store.load(record.id)) ?? record;
  } catch (error) {
    record = stop(record, "blocked", "observation-unavailable", normalizeError(error), now());
    await persist(record);
    return result(record);
  }

  for (;;) {
    if (signal?.aborted || cancelRequested.has(record.id)) {
      record = stop(
        record,
        "cancelled",
        "cancelled",
        cancelRequested.has(record.id)
          ? "The goal session was cancelled by request before this step."
          : "The goal session was cancelled before this step.",
        now(),
      );
      await persist(record);
      return result(record);
    }
    const elapsed = now() - record.createdAt;
    if (elapsed >= record.budget.maxDurationMs || record.step >= record.budget.maxSteps) {
      record = stop(
        record,
        "blocked",
        "budget-exhausted",
        `Goal worker budget exhausted after ${record.step} action(s).`,
        now(),
      );
      await persist(record);
      return result(record);
    }

    const request = goalDecisionRequest(record, observation);
    let decision: ModelDecisionRecord;
    try {
      decision = await provider.decide(request);
    } catch (error) {
      record = stop(record, "blocked", "provider-unavailable", normalizeError(error), now());
      await persist(record);
      return result(record);
    }
    record = { ...record, lastDecision: decision, updatedAt: now() };
    await persist(record);
    const resolution = resolveGoalDecision(record, observation, decision, now);
    if ("stopped" in resolution) {
      await persist(resolution.stopped);
      return result(resolution.stopped);
    }
    const { candidate, interaction } = resolution;
    const cancelled = signal?.aborted || cancelRequested.has(record.id);
    const remainingBudget = record.budget.maxDurationMs - (now() - record.createdAt);
    if (cancelled || remainingBudget <= 0) {
      record = stop(
        record,
        cancelled ? "cancelled" : "blocked",
        cancelled ? "cancelled" : "budget-exhausted",
        cancelled
          ? "The goal session was cancelled before dispatching the selected control."
          : `Goal worker budget exhausted before dispatching action ${record.step + 1}.`,
        now(),
      );
      await persist(record);
      return result(record);
    }
    const action: GoalSessionAction = {
      id: `action-${record.actions.length + 1}`,
      step: record.step + 1,
      candidateId: candidate.id,
      label: candidate.label ?? candidate.text ?? candidate.role ?? candidate.id,
      interaction,
      status: "intended",
      observationDigestBefore: observation.observationDigest,
      evidenceRefs: record.observations.at(-1)?.evidenceRefs ?? [],
      at: now(),
    };
    record = {
      ...record,
      actions: [...record.actions, action],
      pendingAction: {
        actionId: action.id,
        candidateId: action.candidateId,
        observationDigest: action.observationDigestBefore,
        intendedAt: action.at,
      },
      updatedAt: now(),
    };
    await persist(record);
    try {
      if (interaction.kind === "wait") {
        await new Promise((resolve) => setTimeout(resolve, Math.min(interaction.ms, 10_000)));
      } else {
        // A newer frame can show another page or move the selected control.
        // Never replay an old coordinate against a replacement frame.
        await dispatchGoalAction(options.operations, record, action, browserFrame);
      }
      const acknowledged = { ...action, status: "acknowledged" as const, at: now() };
      record = {
        ...record,
        actions: record.actions.map((item) => (item.id === action.id ? acknowledged : item)),
        pendingAction: undefined,
        step: action.step,
        updatedAt: now(),
      };
      await persist(record);
      // A browser interaction can trigger navigation; capturing in the same
      // tick would observe the pre-action page. A bounded settle keeps the
      // next observation honest without inventing a navigation verifier.
      if (record.target.platform === "browser") {
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    } catch (error) {
      const unknown = isOutcomeUnknown(error) || !isProvablePreDispatchRejection(error);
      const failed = {
        ...action,
        status: unknown ? ("unknown" as const) : ("rejected" as const),
        error: normalizeError(error),
        at: now(),
      };
      record = {
        ...record,
        actions: record.actions.map((item) => (item.id === action.id ? failed : item)),
        pendingAction: undefined,
        updatedAt: now(),
      };
      record = stop(
        record,
        unknown ? "uncertain" : "blocked",
        unknown ? "action-uncertain" : "action-rejected",
        unknown
          ? "The target interaction may have been applied. Review the current target before any resume."
          : `The selected control was rejected: ${failed.error}`,
        now(),
      );
      await persist(record);
      return result(record);
    }
    try {
      observation = await capture(record);
      // An acknowledged input can leave the durable semantic proof fenced
      // while the post-action tree is already readable. Observe again once
      // after a bounded settle instead of rejecting the next action against
      // a stale stamp (GOAL-10: on ambiguity, observe again).
      if (observation.screen.semantics !== "current") {
        await new Promise((resolve) => setTimeout(resolve, 1_200));
        observation = await capture(record);
      }
      record = (await store.load(record.id)) ?? record;
      const afterEvidence = record.observations.at(-1)?.evidenceRefs ?? [];
      record = {
        ...record,
        actions: record.actions.map((item) =>
          item.id === action.id
            ? {
                ...item,
                observationDigestAfter: observation.observationDigest,
                evidenceRefs: [...new Set([...item.evidenceRefs, ...afterEvidence])].slice(
                  0,
                  MAX_EVIDENCE_REFS,
                ),
              }
            : item,
        ),
      };
      await persist(record);
    } catch (error) {
      record = stop(record, "blocked", "observation-unavailable", normalizeError(error), now());
      await persist(record);
      return result(record);
    }
  }
}
