import { isSecretReferenceText } from "../sign-in/secret-references.js";
import { recordedStepDigest } from "../recorded/recorded-entrance-proof.js";
import { randomUUID } from "node:crypto";
import { AUTHORING_RAW_CAPTURE_VERSION } from "@relay/protocol";
import type {
  AuthoringAction,
  AuthoringEvidence,
  AuthoringInteraction,
  AuthoringObservation,
  AuthoringSession,
  AuthoringTakeRevision,
} from "@relay/protocol";
import { fieldEntryLabel } from "./authoring-field-label.js";
import { actionSource, stepsForInteraction } from "./authoring-action-steps.js";
import { currentRevision } from "./authoring-session-screen-proof.js";
import { AuthoringStateError } from "./authoring-session-state.js";
import {
  MAX_AUTHORING_RETAINED_OBSERVATIONS,
  retainAuthoringObservations,
} from "./authoring-observation-links.js";
import {
  appendAuthoringRawInteraction,
  appendAuthoringRawInteractionIntent,
  appendAuthoringRawInteractionOutcome,
  appendAuthoringRawStop,
} from "./authoring-raw-recording.js";
import { authoringTransitionProofStatus } from "./authoring-transition-proof.js";
import { semanticTargetForRecording } from "./authoring-tap-target.js";
import type { AuthoringObservationRequest } from "./authoring-observation-capture.js";
import {
  hasAuthoringBusyControl,
  inferredAuthoringCompletionWait,
} from "./authoring-completion-wait.js";

/** The narrow runtime surface needed while one Take is actively recording. */
export type AuthoringRecordingRuntime<Captured> = {
  captureFullPage?(session: AuthoringSession): Promise<{
    evidence: AuthoringEvidence[];
    label: string;
    fullPage?: import("@relay/protocol").AuthoringFullPageCapture;
  }>;
  observe(session: AuthoringSession, request?: AuthoringObservationRequest): Promise<Captured>;
  execute(session: AuthoringSession, interaction: AuthoringInteraction): Promise<void>;
  settle?(ms: number): Promise<void>;
  stopVideo?(
    session: AuthoringSession,
  ): Promise<{ data?: Uint8Array; mime?: string; warning?: string }>;
};

export type PersistedAuthoringObservation = {
  observation: AuthoringObservation;
  evidence: AuthoringEvidence[];
};

/**
 * Session persistence and capture plumbing are deliberately injected. This
 * keeps the recording lifecycle testable without teaching it about the
 * session store's queue, filesystem layout, or operation context.
 */
export type AuthoringRecordingLifecycleDependencies<Captured> = {
  now(): number;
  persistObservation(captured: Captured): Promise<PersistedAuthoringObservation>;
  persistEvidence(input: {
    kind: AuthoringEvidence["kind"];
    capturedAt: number;
    data: Uint8Array | string;
    mime?: string;
    startMs?: number;
    endMs?: number;
  }): Promise<AuthoringEvidence>;
  nextRevision(
    session: AuthoringSession,
    reason: AuthoringTakeRevision["reason"],
    mutate: (previous: AuthoringTakeRevision) => AuthoringTakeRevision,
  ): AuthoringSession;
  /** Used only for pre-dispatch intent and terminal-outcome durability. */
  writeSession(session: AuthoringSession): Promise<void>;
};

/**
 * Capture the final Take endpoint after sealing the video transport. iOS
 * recording and snapshots can share XCTest, so reversing this order can
 * destroy the video before it is persisted.
 */
export async function finishAuthoringRecording<Captured>(
  session: AuthoringSession,
  runtime: AuthoringRecordingRuntime<Captured>,
  dependencies: AuthoringRecordingLifecycleDependencies<Captured>,
  options: { inferCompletion?: boolean } = {},
): Promise<AuthoringSession> {
  const { now, persistEvidence, persistObservation, nextRevision } = dependencies;
  const stoppedAt = now();
  const video = await runtime.stopVideo?.(session);
  const rawEvents = session.take?.rawEvents;
  if (
    currentRevision(session).actions.length === 0 &&
    session.take?.rawCaptureVersion === AUTHORING_RAW_CAPTURE_VERSION &&
    rawEvents?.[0]?.kind === "take-start" &&
    rawEvents.every((event) => event.kind === "take-start" || event.kind === "observation")
  ) {
    // Version 2 persists interaction intent before native dispatch. Only its
    // untouched history proves that this empty Take needs no final device
    // evidence. The store cancels it; retain its existing captures without
    // promoting an old endpoint or manufacturing a fresh stop frame.
    if (video?.data) {
      const before = currentRevision(session).before?.capturedAt ?? session.take.createdAt;
      const videoEndMs = Math.max(0, stoppedAt - before);
      const videoEvidence = await persistEvidence({
        kind: "video",
        capturedAt: now(),
        data: video.data,
        mime: video.mime ?? "video/mp4",
        startMs: 0,
        endMs: videoEndMs,
      });
      session = nextRevision(session, "recording", (revision) => ({
        ...revision,
        evidence: [...revision.evidence, videoEvidence],
        videoClip: { startMs: 0, endMs: videoEndMs },
      }));
    }
    if (video?.warning) session.error = video.warning;
    return session;
  }
  const captured = await persistObservation(await runtime.observe(session));
  const completion =
    options.inferCompletion === false || currentRevision(session).actions.length === 0
      ? undefined
      : inferredAuthoringCompletionWait(currentRevision(session).after, captured.observation);
  if (completion) {
    session = await recordAuthoringInteraction(session, completion, runtime, dependencies);
  }
  const endpoint = completion ? currentRevision(session).after! : captured.observation;
  const before = currentRevision(session).before?.capturedAt ?? captured.observation.capturedAt;
  const videoEndMs = Math.max(0, stoppedAt - before);
  const videoEvidence = video?.data
    ? [
        await persistEvidence({
          kind: "video",
          capturedAt: now(),
          data: video.data,
          mime: video.mime ?? "video/mp4",
          startMs: 0,
          endMs: videoEndMs,
        }),
      ]
    : [];
  session = nextRevision(session, "recording", (revision) => ({
    ...revision,
    // Do not infer an idle pause from time spent before Stop. Explicit wait
    // interactions are already stored as replay steps; operator review time is
    // not executable behavior and must never slow every replay.
    actions: revision.actions,
    evidence: [...revision.evidence, ...captured.evidence, ...videoEvidence],
    after: endpoint,
    ...(videoEvidence[0] ? { videoClip: { startMs: 0, endMs: videoEndMs } } : {}),
  }));
  const raw = appendAuthoringRawStop(session.take!, {
    target: session.target,
    recordedAt: stoppedAt,
    observation: endpoint,
    evidenceIds: [...endpoint.evidenceIds, ...videoEvidence.map((item) => item.id)],
  });
  if (raw) session = { ...session, take: { ...session.take!, ...raw } };
  if (video?.warning) session.error = video.warning;
  return session;
}

function interactionLabel(
  interaction: AuthoringInteraction,
  targetKind: AuthoringSession["target"]["kind"],
  targetName?: string,
): string | undefined {
  if (interaction.kind === "tap" && targetKind === "browser") {
    const name = targetName ?? interaction.target.label?.trim() ?? interaction.target.text?.trim();
    return name ? `Click “${name}”` : "Click the page";
  }
  if (targetName) return `Tap “${targetName}”`;
  if (
    interaction.kind === "observe" ||
    interaction.kind === "screenshot" ||
    interaction.kind === "steps"
  )
    return interaction.label;
  return undefined;
}

/** A browser sends a separate insert for every keystroke. Keep the raw
 * receipts and observations, but edit and replay one contiguous field value. */
function extendBrowserTyping(
  revision: AuthoringTakeRevision,
  next: AuthoringAction,
  entrance: AuthoringObservation | undefined,
  exit: AuthoringObservation,
): AuthoringAction | undefined {
  const previous = revision.actions.at(-1);
  const first = previous?.steps[0];
  const last = next.steps[0];
  if (
    previous?.source !== "captured" ||
    next.source !== "captured" ||
    previous.steps.length !== 1 ||
    next.steps.length !== 1 ||
    first?.kind !== "type" ||
    last?.kind !== "type" ||
    first.target ||
    last.target ||
    first.mode === "replace" ||
    last.mode === "replace" ||
    first.group !== last.group ||
    !entrance ||
    previous.exitObservationId !== entrance.id
  )
    return;
  const start = revision.observations?.find((item) => item.id === previous.entranceObservationId);
  if (!start) return;
  // A segmented form may move focus automatically, without a click or Tab.
  const a = start.nodes?.find((node) => node.focused === true);
  const b = entrance.nodes?.find((node) => node.focused === true);
  if (
    a?.browserScope !== b?.browserScope ||
    a?.identifier !== b?.identifier ||
    a?.index !== b?.index ||
    Boolean(a) !== Boolean(b)
  )
    return;
  const text = first.text + last.text;
  // Preserve literal input and any existing variable or secret boundaries.
  if (
    text.includes("{{") ||
    isSecretReferenceText(first.text) ||
    isSecretReferenceText(last.text) ||
    isSecretReferenceText(text)
  )
    return;
  return {
    ...previous,
    steps: [{ ...first, text }],
    finishedAt: next.finishedAt,
    exitObservationId: exit.id,
    evidenceIds: next.evidenceIds,
    proofStatus: authoringTransitionProofStatus(start, exit),
  };
}

/**
 * Persist one raw intent before device input, then append exactly one terminal
 * outcome after its exit evidence has been captured. A crash at either write
 * point leaves a truthful durable fact instead of an invented action.
 */
export async function recordAuthoringInteraction<Captured>(
  session: AuthoringSession,
  interaction: AuthoringInteraction,
  runtime: AuthoringRecordingRuntime<Captured>,
  input: AuthoringRecordingLifecycleDependencies<Captured>,
): Promise<AuthoringSession> {
  const { now, persistObservation, nextRevision, writeSession } = input;
  const revisionAtEntrance = currentRevision(session);
  const startedAt = now();
  let entrance = revisionAtEntrance.after ?? revisionAtEntrance.before;
  const discoveryObservations: AuthoringObservation[] = [];
  let entranceEvidence: AuthoringEvidence[] = [];
  let executable = interaction;
  let targetName: string | undefined;
  // Keep the control name for review and replay a unique selector when available.
  if (
    (interaction.kind === "tap" &&
      !interaction.applied &&
      (interaction.target.point ||
        (session.target.platform === "ios" &&
          (interaction.target.identifier || interaction.target.label)))) ||
    ((interaction.kind === "screenshot" || interaction.kind === "observe") &&
      hasAuthoringBusyControl(revisionAtEntrance.after))
  ) {
    // The last endpoint can predate a transition or a user's external input.
    // Never derive a semantic selector from that potentially stale tree.
    const request =
      interaction.kind === "tap" && session.target.platform === "ios"
        ? {
            ...(interaction.target.identifier
              ? { includeIdentifiers: [interaction.target.identifier] }
              : {}),
            ...(interaction.target.label ? { includeLabels: [interaction.target.label] } : {}),
          }
        : undefined;
    const fresh = await persistObservation(await runtime.observe(session, request));
    entrance = fresh.observation;
    entranceEvidence = fresh.evidence;
    const completion = revisionAtEntrance.actions.length
      ? inferredAuthoringCompletionWait(revisionAtEntrance.after, entrance)
      : undefined;
    if (completion) {
      session = await recordAuthoringInteraction(session, completion, runtime, input);
      return recordAuthoringInteraction(session, interaction, runtime, input);
    }
    let semantic =
      interaction.kind === "tap"
        ? semanticTargetForRecording(interaction.target, entrance)
        : undefined;
    if (semantic && interaction.kind === "tap") {
      if (session.target.platform === "ios" && interaction.target.point) {
        // A point's discovery census could not request the selector it had
        // not discovered yet. Capture that exact selector before dispatch;
        // the empty first census must never be relabeled as its entrance.
        const selected = await persistObservation(
          await runtime.observe(session, {
            ...(semantic.target.identifier
              ? { includeIdentifiers: [semantic.target.identifier] }
              : {}),
            ...(semantic.target.label ? { includeLabels: [semantic.target.label] } : {}),
          }),
        );
        const confirmed = semanticTargetForRecording(interaction.target, selected.observation);
        if (
          !confirmed ||
          confirmed.target.identifier !== semantic.target.identifier ||
          confirmed.target.label !== semantic.target.label
        ) {
          throw new AuthoringStateError(
            "The control changed before it could be recorded. Select it again.",
          );
        }
        discoveryObservations.push(entrance);
        entrance = selected.observation;
        entranceEvidence.push(...selected.evidence);
        semantic = confirmed;
      }
      executable = { ...interaction, target: semantic.target };
      targetName = semantic.name;
    }
  }
  const retainedEntrance = retainAuthoringObservations(revisionAtEntrance.observations, [
    ...discoveryObservations,
    entrance,
  ]);
  // Reserve an endpoint before issuing input. Losing a source/exit link after
  // a successful tap would make the durable revision misleading.
  if (!retainedEntrance || retainedEntrance.length >= MAX_AUTHORING_RETAINED_OBSERVATIONS) {
    throw new AuthoringStateError(
      `A Take can retain at most ${MAX_AUTHORING_RETAINED_OBSERVATIONS} action observations; stop and trim it before recording another action`,
    );
  }
  const intent = appendAuthoringRawInteractionIntent(session.take!, {
    target: session.target,
    interaction,
    startedAt,
    entrance,
  });
  const { intentEventId, ...intentRaw } = intent ?? {};
  if (intentEventId) {
    // This write is intentionally before native dispatch. If Relay or the
    // target dies during the input, recovery retains the pending intent rather
    // than fabricating a completed action.
    session = { ...session, take: { ...session.take!, ...intentRaw } };
    await writeSession(session);
  }
  const appendTerminalOutcome = async (outcome: "failed" | "unknown") => {
    if (!intentEventId) return;
    const raw = appendAuthoringRawInteractionOutcome(session.take!, {
      target: session.target,
      intentEventId,
      outcome,
      finishedAt: now(),
    });
    if (raw) {
      session = { ...session, take: { ...session.take!, ...raw } };
      await writeSession(session);
    }
  };
  let fullPage:
    | {
        evidence: AuthoringEvidence[];
        label: string;
        fullPage?: import("@relay/protocol").AuthoringFullPageCapture;
      }
    | undefined;
  let nativeDispatchCompleted = false;
  try {
    if (interaction.kind === "screenshot" && interaction.fullPage) {
      if (!runtime.captureFullPage)
        throw new AuthoringStateError("Full-page capture is unavailable.");
      fullPage = await runtime.captureFullPage(session);
    }
    if (
      !["reusable", "observe", "screenshot", "wait"].includes(interaction.kind) &&
      !("applied" in interaction && interaction.applied)
    ) {
      await runtime.execute(session, executable);
      nativeDispatchCompleted = true;
      // Native input acknowledgement precedes the navigation animation. Allow
      // the new screen to arrive before freezing its screenshot and tree.
      await runtime.settle?.(400);
    } else if (interaction.kind === "wait" && interaction.ms > 0) {
      await runtime.execute(session, interaction);
      nativeDispatchCompleted = true;
    }
  } catch (error) {
    await appendTerminalOutcome("failed");
    throw error;
  }
  let captured: PersistedAuthoringObservation;
  try {
    captured = await persistObservation(await runtime.observe(session));
  } catch (error) {
    await appendTerminalOutcome(nativeDispatchCompleted ? "unknown" : "failed");
    throw error;
  }
  const observations = retainAuthoringObservations(retainedEntrance, [captured.observation]);
  if (!observations) {
    await appendTerminalOutcome(nativeDispatchCompleted ? "unknown" : "failed");
    throw new AuthoringStateError(
      `A Take can retain at most ${MAX_AUTHORING_RETAINED_OBSERVATIONS} action observations; the new action was not saved`,
    );
  }
  // Finish after Relay has captured the resulting state. The next gap then
  // measures human idle time, not device execution or evidence I/O.
  const finishedAt = now();
  const actionId = `action-${randomUUID()}`;
  const steps = stepsForInteraction(executable, actionId, session.group);
  const label =
    fullPage?.label ??
    (session.target.kind === "browser" && interaction.kind === "type" && !interaction.target
      ? fieldEntryLabel(entrance)
      : interactionLabel(interaction, session.target.kind, targetName));
  const action: AuthoringAction = {
    id: actionId,
    source: actionSource(interaction),
    recordedAt: startedAt,
    startedAt,
    finishedAt,
    steps,
    ...(session.target.platform === "ios" &&
    (interaction.kind === "tap" || interaction.kind === "steps")
      ? {
          entranceCaptureVersion: 1 as const,
          entranceCaptureRevision: revisionAtEntrance.revision + 1,
          ...(steps.length === 1 ? { entranceStepDigest: recordedStepDigest(steps[0]!) } : {}),
        }
      : {}),
    evidenceIds: [...(fullPage?.evidence ?? []), ...captured.evidence].map((item) => item.id),
    ...(entrance
      ? {
          entranceObservationId: entrance.id,
          exitObservationId: captured.observation.id,
          proofStatus: authoringTransitionProofStatus(entrance, captured.observation),
        }
      : {}),
    ...(label ? { label } : {}),
    ...(fullPage?.fullPage ? { fullPage: fullPage.fullPage } : {}),
    ...(interaction.kind === "tap" && interaction.browserResolution
      ? { browserResolution: interaction.browserResolution }
      : {}),
  };
  const extended =
    session.target.kind === "browser" && interaction.kind === "type"
      ? extendBrowserTyping(revisionAtEntrance, action, entrance, captured.observation)
      : undefined;
  const next = nextRevision(session, "recording", (revision) => {
    // The interval between completed interactions is operator/CUA idle time,
    // not application behavior. Only an explicit `{ kind: "wait", ms }`
    // interaction becomes a replay sleep, so app timing remains deterministic
    // and editable without replaying human thinking time.
    return {
      ...revision,
      ...(action.entranceCaptureVersion === 1 ? { entranceCaptureVersion: 1 as const } : {}),
      actions: extended
        ? [...revision.actions.slice(0, -1), extended]
        : [...revision.actions, action],
      evidence: [
        ...revision.evidence,
        ...entranceEvidence,
        ...(fullPage?.evidence ?? []),
        ...captured.evidence,
      ],
      observations,
      after: captured.observation,
    };
  });
  const raw = intentEventId
    ? appendAuthoringRawInteractionOutcome(next.take!, {
        target: next.target,
        intentEventId,
        outcome: "succeeded",
        finishedAt,
        action: extended ?? action,
        exit: captured.observation,
      })
    : appendAuthoringRawInteraction(next.take!, {
        target: next.target,
        interaction,
        action: extended ?? action,
        entrance,
        exit: captured.observation,
      });
  return raw ? { ...next, take: { ...next.take!, ...raw } } : next;
}
