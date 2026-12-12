import assert from "node:assert/strict";
import test from "node:test";
import type { AuthoringSession } from "@relay/protocol";
import { snapshotFromAuthoringSession } from "./authoring-projection.js";
import { registerRecordedControlDisplayAliasResolver } from "./recorded-step-presentation.js";
import type { FrozenAuthorTestIdentity, WorkflowRef } from "./types.js";

const session: AuthoringSession = {
  schemaVersion: 1,
  id: "session-watch",
  organizationId: "local",
  projectId: "project-1",
  actorId: "agent:test",
  actorKind: "agent",
  appMapId: "map-1",
  testName: "Observed settings",
  state: "reviewing",
  target: { kind: "device", platform: "android", targetId: "device-1" },
  captureProvenance: {
    schemaVersion: 1,
    mode: "watch-and-infer",
    origin: "observed-transition",
  },
  leaseId: "lease-1",
  expectedAppMapRevision: 1,
  take: {
    id: "take-1",
    state: "reviewing",
    createdAt: 1,
    updatedAt: 2,
    currentRevision: 1,
    revisions: [
      {
        id: "revision-1",
        takeId: "take-1",
        revision: 1,
        createdAt: 1,
        createdBy: "agent:test",
        reason: "recording",
        actions: [
          {
            id: "action-1",
            source: "captured",
            recordedAt: 1,
            startedAt: 1,
            finishedAt: 2,
            steps: [{ kind: "tap", target: { label: "Settings" } }],
            evidenceIds: [],
          },
        ],
        evidence: [],
      },
    ],
    replayAttempts: [],
  },
  createdAt: 1,
  updatedAt: 2,
};

const frozen: FrozenAuthorTestIdentity = {
  title: "Observed settings",
  actorId: "agent:test",
  appMapId: "map-1",
  appMapRevision: 1,
  target: session.target,
};

test("recording review projects a registered control alias without renaming custom intent", (t) => {
  t.after(
    registerRecordedControlDisplayAliasResolver(({ control }) =>
      control.bundleId === "example.chat" && control.identifier === "input_send_button"
        ? "Send message"
        : undefined,
    ),
  );
  const recorded = structuredClone(session);
  const revision = recorded.take!.revisions[0]!;
  const action = revision.actions[0]!;
  action.label = "Tap “input_send_button”";
  action.steps = [{ kind: "tap", target: { identifier: "input_send_button" } }];
  action.entranceObservationId = "send-source";
  revision.before = {
    id: "send-source",
    capturedAt: 1,
    evidenceIds: [],
    screen: { id: "composer", fingerprint: "composer", capturedAt: 1, source: "recording" },
    nodes: [{ identifier: "input_send_button", bundleId: "example.chat", hittable: true }],
  };
  const projected = snapshotFromAuthoringSession({ frozen, session: recorded }).review!.actions[0]!;
  assert.equal(projected.intent, "Tap “Send message”");
  assert.equal(projected.label, "Tap “Send message”");
  assert.equal(action.label, "Tap “input_send_button”");
  const executable = action.steps[0]!;
  assert.equal(executable.kind, "tap");
  if (executable.kind === "tap") assert.equal(executable.target?.identifier, "input_send_button");
  action.label = "Submit the expert request";
  assert.equal(
    snapshotFromAuthoringSession({ frozen, session: recorded }).review!.actions[0]!.intent,
    "Submit the expert request",
  );
  action.label = "Tap “input_send_button”";
  revision.before.nodes![0]!.bundleId = "example.app";
  assert.equal(
    snapshotFromAuthoringSession({ frozen, session: recorded }).review!.actions[0]!.intent,
    "Tap “input_send_button”",
  );
});

test("inferred recording projections are visibly unproved and cannot be approved", () => {
  const snapshot = snapshotFromAuthoringSession({
    ref: "opaque" as WorkflowRef,
    frozen,
    session,
  });

  assert.equal(snapshot.capture?.mode, "watch-and-infer");
  assert.equal(snapshot.capture?.proof, "inferred-unproved");
  assert.equal(snapshot.capture?.replayRequiredBeforeApproval, true);
  assert.equal(snapshot.review?.actions[0]?.captureProof, "inferred-unproved");
  assert.equal(snapshot.review?.replayRequired, true);
  assert.equal(snapshot.allowedNextActions.includes("approve"), false);
  assert.match(snapshot.problems[0]?.title ?? "", /not proved/u);
});

test("a passing replay upgrades inferred actions without rewriting their provenance", () => {
  const replayed = structuredClone(session);
  replayed.take!.replayAttempts.push({
    id: "replay-1",
    takeId: "take-1",
    takeRevision: 1,
    startedAt: 3,
    finishedAt: 4,
    outcome: "passed",
    evidence: [],
  });
  const snapshot = snapshotFromAuthoringSession({
    ref: "opaque" as WorkflowRef,
    frozen,
    session: replayed,
  });

  assert.equal(snapshot.capture?.mode, "watch-and-infer");
  assert.equal(snapshot.capture?.proof, "replay-proved");
  assert.equal(snapshot.review?.actions[0]?.captureProof, "replay-proved");
  assert.equal(snapshot.allowedNextActions.includes("approve"), true);
});

test("a verified live demonstration allows saving without claiming replay proof", () => {
  const recorded = structuredClone(session);
  recorded.captureProvenance = {
    schemaVersion: 1,
    mode: "control-and-record",
    origin: "relay-control",
  };
  recorded.take!.replayAttempts.push({
    source: "recording",
    id: "recording-proof",
    takeId: "take-1",
    takeRevision: 1,
    startedAt: 1,
    finishedAt: 2,
    outcome: "passed",
    evidence: [],
  });
  const snapshot = snapshotFromAuthoringSession({ frozen, session: recorded });
  assert.equal(snapshot.review?.latestReplay?.source, "recording");
  assert.equal(snapshot.capture?.proof, "relay-controlled");
  assert.equal(snapshot.review?.actions[0]?.captureProof, "relay-controlled");
  assert.equal(snapshot.review?.replayRequired, false);
  assert.equal(snapshot.allowedNextActions.includes("approve"), true);
});

test("point interactions remain distinguishable in human recording review", () => {
  const withPoint = structuredClone(session);
  withPoint.take!.revisions[0]!.actions[0]!.steps = [
    { kind: "tap", target: { point: { x: 148.4, y: 92.6 } } },
  ];

  const snapshot = snapshotFromAuthoringSession({
    ref: "opaque" as WorkflowRef,
    frozen,
    session: withPoint,
  });

  assert.equal(snapshot.review?.actions[0]?.intent, "Tap at 148, 93");
});

test("control-only waits expose editable conditions without changing capture provenance", () => {
  const waiting = structuredClone(session);
  const action = waiting.take!.revisions[0]!.actions[0]!;
  action.steps = [
    { kind: "expect", condition: "gone", target: { label: "Stop message" }, timeoutMs: 300_000 },
    { kind: "wait-for", target: { identifier: "response.copy" }, timeoutMs: 120_000 },
    { kind: "expect", condition: "visible", target: { label: "Done" } },
  ];
  const projected = snapshotFromAuthoringSession({ frozen, session: waiting }).review!.actions[0]!;
  assert.deepEqual(projected.waitConditions, [
    { kind: "expect", condition: "gone", target: { label: "Stop message" }, timeoutMs: 300_000 },
    {
      kind: "wait-for",
      condition: "visible",
      target: { identifier: "response.copy" },
      timeoutMs: 120_000,
    },
    { kind: "expect", condition: "visible", target: { label: "Done" } },
  ]);
  assert.equal(projected.captureProof, "inferred-unproved");
  assert.equal(waiting.take!.revisions[0]!.actions[0]!.steps.length, 3);
});

test("wait editor projection omits mixed actions, scoped targets and unsupported budgets", () => {
  const wait = { kind: "wait-for" as const, target: { label: "Done" }, timeoutMs: 15_000 };
  const unsupported = [
    [wait, { kind: "tap" as const, target: { label: "Save" } }],
    [{ ...wait, target: { text: "private document contents" } }],
    [{ ...wait, target: { label: "Done", heading: "Account" } }],
    [{ ...wait, target: { label: "Done", identifier: "done" } }],
    [{ ...wait, optional: true }],
    [{ ...wait, when: { target: { label: "Busy" }, condition: "present" as const } }],
    [{ ...wait, note: "Keep retained step metadata" }],
    [{ ...wait, timeoutMs: Number.NaN }],
    [{ ...wait, timeoutMs: -1 }],
    Array.from({ length: 17 }, () => wait),
  ];
  for (const steps of unsupported) {
    const waiting = structuredClone(session);
    waiting.take!.revisions[0]!.actions[0]!.steps = steps;
    const projected = snapshotFromAuthoringSession({ frozen, session: waiting }).review!
      .actions[0]!;
    assert.equal(projected.waitConditions, undefined);
    assert.doesNotMatch(JSON.stringify(projected), /private document contents/u);
  }
});

test("review projects bounded action evidence and timeline metadata without payloads", () => {
  const detailed = structuredClone(session);
  const revision = detailed.take!.revisions[0]!;
  const action = revision.actions[0]!;
  action.startedAt = 100;
  action.finishedAt = 350;
  action.steps = [{ kind: "type", text: "typed-secret-value" }];
  action.evidenceIds = ["evidence-action"];
  action.entranceObservationId = "observation-before";
  action.exitObservationId = "observation-after";
  revision.videoClip = { startMs: 1_500, endMs: 1_850 };
  revision.evidence = [
    {
      id: "evidence-action",
      kind: "screenshot",
      capturedAt: 200,
      uri: "/private/typed-secret-value.png",
      bytes: 12,
    },
    {
      id: "evidence-entrance",
      kind: "snapshot",
      capturedAt: 90,
      uri: "/private/tree.json",
    },
  ];
  revision.observations = [
    {
      id: "observation-before",
      capturedAt: 80,
      screen: {
        id: "screen-before",
        fingerprint: "fp-before",
        capturedAt: 80,
        source: "recording",
      },
      evidenceIds: ["evidence-entrance"],
      nodes: [{ value: "typed-secret-value" }],
    },
    {
      id: "observation-after",
      capturedAt: 400,
      screen: { id: "screen-after", fingerprint: "fp-after", capturedAt: 400, source: "recording" },
      evidenceIds: ["evidence-action"],
    },
  ];

  const snapshot = snapshotFromAuthoringSession({ frozen, session: detailed });
  const review = snapshot.review!;
  const reviewedAction = review.actions[0]!;

  assert.equal(review.currentRevision, 1);
  assert.equal(review.revisionCount, 1);
  assert.deepEqual(review.videoClip, { startMs: 1_500, endMs: 1_850 });
  assert.equal(reviewedAction.kind, "type");
  assert.equal(reviewedAction.startedAt, 100);
  assert.equal(reviewedAction.finishedAt, 350);
  assert.equal(reviewedAction.durationMs, 250);
  assert.deepEqual(reviewedAction.evidenceIds, ["evidence-action", "evidence-entrance"]);
  assert.equal(reviewedAction.evidenceCount, 2);
  assert.deepEqual(reviewedAction.evidenceKinds, ["screenshot", "snapshot"]);
  assert.deepEqual(reviewedAction.evidence, [
    { id: "evidence-action", kind: "screenshot", capturedAt: 200, roles: ["action", "exit"] },
    { id: "evidence-entrance", kind: "snapshot", capturedAt: 90, roles: ["entrance"] },
  ]);
  assert.deepEqual(review.timeline, {
    startedAt: 80,
    finishedAt: 400,
    durationMs: 320,
    actionCount: 1,
    evidenceCount: 2,
    observationCount: 2,
  });
  assert.doesNotMatch(JSON.stringify(review), /typed-secret-value/u);
  assert.doesNotMatch(JSON.stringify(review), /nodes/u);
});

test("durable review offers observation recovery only for an interrupted replay", async () => {
  const { createRelayWorkflows } = await import("./index.js");
  const { createScriptedRelayClient } = await import("./testing.js");
  for (const transition of [
    "authoring-replay-outcome-unknown",
    "authoring-approve-outcome-unknown",
    "authoring-replay-requested",
  ]) {
    const scripted = createScriptedRelayClient([
      {
        id: "workflow.get",
        output: {
          session,
          workflow: {
            record: {
              schemaVersion: 1,
              workflowId: "workflow",
              organizationId: "local",
              projectId: "project-1",
              kind: "author-test",
              version: 4,
              status: transition.endsWith("-requested") ? "active" : "needs-attention",
              frozenIdentity: frozen,
              resource: { kind: "authoring-session", id: session.id },
              createdBy: "agent:test",
              lastActorId: "agent:test",
              createdAt: 1,
              updatedAt: 4,
              expiresAt: 100_000,
              lastTransition: transition,
            },
            audit: [],
          },
        },
      },
    ]);
    const snapshot = await createRelayWorkflows(scripted.client).inspectAuthoring("workflow");
    assert.equal(
      snapshot.review?.recovery,
      transition === "authoring-replay-outcome-unknown" ? "observe" : undefined,
    );
    assert.deepEqual(snapshot.allowedNextActions, ["inspect"]);
    assert.equal(snapshot.allowedNextActions.includes("approve"), false);
  }
});

test("editing after a failed replay retains its history without reporting it as the new revision result", () => {
  const edited = structuredClone(session);
  edited.take!.replayAttempts.push({
    id: "failed-replay",
    takeId: "take-1",
    takeRevision: 1,
    startedAt: 3,
    finishedAt: 4,
    outcome: "failed",
    error: "Old target mismatch",
    evidence: [],
  });
  edited.take!.currentRevision = 2;
  edited.take!.revisions.push({
    ...structuredClone(edited.take!.revisions[0]!),
    id: "revision-2",
    revision: 2,
    reason: "edit",
    createdAt: 5,
  });
  const snapshot = snapshotFromAuthoringSession({ frozen, session: edited });
  assert.equal(snapshot.review?.latestReplay, undefined);
  assert.equal(snapshot.review?.replayRequired, true);
  assert.ok(
    !snapshot.problems.some(
      (problem) => problem.title === "Replay did not prove the reviewed recording",
    ),
  );
  assert.equal(edited.take!.replayAttempts.length, 1);
});

test("failed replay identifies the fourth reviewed action instead of the adapter's Step 1", () => {
  const replayed = structuredClone(session);
  replayed.captureProvenance = {
    schemaVersion: 1,
    mode: "control-and-record",
    origin: "relay-control",
  };
  const revision = replayed.take!.revisions[0]!;
  revision.actions = Array.from({ length: 4 }, (_, index) => ({
    ...revision.actions[0]!,
    id: `action-${index + 1}`,
    label: index === 3 ? "Settings" : `Step ${index + 1}`,
  }));
  const error =
    "Step 1 (Tap identifier open-settings): tap failed: named target absent from current Android accessibility tree: selector is not present in the current accessibility tree (identifier open-settings)";
  replayed.take!.replayAttempts.push({
    id: "replay-failed",
    takeId: "take-1",
    takeRevision: 1,
    startedAt: 3,
    finishedAt: 4,
    outcome: "failed",
    error,
    evidence: [
      { id: "failure-frame", kind: "screenshot", capturedAt: 3, uri: "/private/frame.png" },
    ],
    observations: [
      {
        id: "failure-entrance",
        capturedAt: 3,
        screen: { id: "screen", fingerprint: "before-failure", capturedAt: 3, source: "run" },
        evidenceIds: ["failure-frame"],
      },
    ],
    actionProofs: Object.fromEntries(
      revision.actions.map((action, index) => [
        action.id,
        {
          actionId: action.id,
          outcome: index === 3 ? "failed" : "passed",
          proofStatus: "unresolved",
          transition: "unproven",
          ...(index === 3
            ? { error, entranceObservationId: "failure-entrance", evidenceIds: ["failure-frame"] }
            : { evidenceIds: [] }),
        },
      ]),
    ),
  });
  const projected = snapshotFromAuthoringSession({ frozen, session: replayed });
  assert.deepEqual(projected.review!.latestReplay!.failedAction, {
    actionId: "action-4",
    ordinal: 4,
    intent: "Settings",
    detail: "The control is not available on this screen.",
    evidence: [{ id: "failure-frame", kind: "screenshot", capturedAt: 3, roles: ["entrance"] }],
  });
  assert.equal(
    projected.problems[0]!.detail,
    "Step 4 · Settings: The control is not available on this screen.",
  );
  assert.doesNotMatch(projected.problems[0]!.detail, /Step 1|selector|open-settings|accessibility/);
  assert.equal(projected.review!.latestReplay!.error, error);
  assert.equal(projected.allowedNextActions.includes("edit"), true);
  assert.equal(projected.allowedNextActions.includes("approve"), false);
  // Missing, stale, or mismatched proof identities cannot name a failed step.
  const replay = replayed.take!.replayAttempts[0]!;
  replay.actionProofs!["action-4"]!.actionId = "another-action";
  assert.equal(
    snapshotFromAuthoringSession({ frozen, session: replayed }).review!.latestReplay!.failedAction,
    undefined,
  );
  replay.actionProofs = {};
  assert.equal(
    snapshotFromAuthoringSession({ frozen, session: replayed }).review!.latestReplay!.failedAction,
    undefined,
  );
  replay.takeRevision = 2;
  assert.equal(
    snapshotFromAuthoringSession({ frozen, session: replayed }).review!.latestReplay,
    undefined,
  );
});

test("a recording cancelled during failed preparation retains its cause", () => {
  const failed = {
    ...structuredClone(session),
    state: "cancelled" as const,
    take: undefined,
    error: "Semantic inspection is quarantined",
  };
  const snapshot = snapshotFromAuthoringSession({ frozen, session: failed });
  assert.equal(snapshot.stage, "cancelled");
  assert.equal(snapshot.phase, "failed");
  assert.equal(snapshot.problems[0]?.detail, failed.error);
  assert.deepEqual(snapshot.allowedNextActions, ["inspect"]);
});

test("review shares a single tap's position only as screen fractions", () => {
  const recorded = structuredClone(session);
  const action = recorded.take!.revisions[0]!.actions[0]!;
  action.steps = [
    {
      kind: "tap",
      target: { point: { x: 270, y: 1170, referenceBounds: { width: 1080, height: 2340 } } },
    },
  ];
  const projected = snapshotFromAuthoringSession({ frozen, session: recorded }).review!.actions[0]!;
  assert.deepEqual(projected.tapPoint, { xRatio: 0.25, yRatio: 0.5 });

  action.steps = [{ kind: "tap", target: { point: { x: 270, y: 1170 } } }];
  assert.equal(
    snapshotFromAuthoringSession({ frozen, session: recorded }).review!.actions[0]!.tapPoint,
    undefined,
  );
});

test("a browser click keeps its original marker after promotion to a named control", () => {
  const recorded = structuredClone(session);
  recorded.target = { kind: "browser", platform: "browser", targetId: "browser-1" };
  const source = { kind: "authoring-runtime" as const, target: recorded.target };
  const revision = recorded.take!.revisions[0]!;
  const action = revision.actions[0]!;
  action.entranceObservationId = "before";
  action.steps = [{ kind: "tap", target: { label: "Pay now" } }];
  action.label = "Click “Pay now”";
  revision.before = {
    id: "before",
    capturedAt: 1,
    evidenceIds: [],
    screen: { id: "before", fingerprint: "before", capturedAt: 1, source: "recording" },
  };
  recorded.take!.rawCaptureVersion = 2;
  recorded.take!.rawEvents = [
    {
      id: "intent",
      sequence: 1,
      source,
      kind: "interaction-intent",
      startedAt: 1,
      recordedAt: 1,
      links: { entranceObservationId: "before", evidenceIds: [] },
      interaction: {
        kind: "tap",
        target: {
          strategies: ["point"],
          point: { x: 42, y: 19, referenceBounds: { width: 1280, height: 800 } },
        },
      },
    },
    {
      id: "outcome",
      sequence: 2,
      source,
      kind: "interaction-outcome",
      intentEventId: "intent",
      outcome: "succeeded",
      finishedAt: 2,
      recordedAt: 2,
      links: { actionId: action.id, evidenceIds: [] },
    },
  ];
  const project = () =>
    snapshotFromAuthoringSession({ frozen, session: recorded }).review!.actions[0]!;
  assert.equal(project().intent, "Click “Pay now”");
  assert.deepEqual(project().tapPoint, { xRatio: 42 / 1280, yRatio: 19 / 800 });
  action.source = "manual";
  assert.equal(project().tapPoint, undefined);
  action.source = "captured";
  action.entranceObservationId = "different-frame";
  assert.equal(project().tapPoint, undefined);
});
