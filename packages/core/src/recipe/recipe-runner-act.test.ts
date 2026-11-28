import assert from "node:assert/strict";
import test from "node:test";
import type { RecipeStep } from "@relay/protocol";
import type { Device } from "../device/device.js";
import {
  actCandidates,
  concreteStepsForDecision,
  normalizeActDecision,
  registerActDecider,
  runActStep,
  type ActDecision,
  type ActObservation,
} from "./recipe-runner-act.js";

const device = {} as Device;

function context() {
  const lines: string[] = [];
  const artifacts: { kind: string; capturedAt: number; data: unknown }[] = [];
  return { ctx: { log: (line: string) => lines.push(line), artifacts }, lines, artifacts };
}

const screen: ActObservation = {
  candidates: actCandidates([
    { label: "Settings", type: "Button", rect: { x: 0, y: 0, width: 20, height: 10 } },
    { identifier: "search", type: "TextField", rect: { x: 0, y: 20, width: 100, height: 10 } },
    { label: "Hidden", visibleToUser: false },
  ]),
};

test("candidates keep visible controls and mark editable fields", () => {
  assert.deepEqual(
    screen.candidates.map(({ id, label, identifier, editable }) => ({
      id,
      label,
      identifier,
      editable,
    })),
    [
      { id: "c1", label: "Settings", identifier: undefined, editable: undefined },
      { id: "c2", label: undefined, identifier: "search", editable: true },
    ],
  );
  assert.deepEqual(screen.candidates[0]!.target, { label: "Settings", point: { x: 10, y: 5 } });
  assert.deepEqual(screen.candidates[1]!.target, { identifier: "search" });
});

test("decisions translate into ordinary recipe steps", () => {
  assert.deepEqual(
    concreteStepsForDecision(
      { action: "type", text: "shoes", candidateId: "c2", submit: true, reason: "search" },
      screen.candidates,
    ).steps,
    [
      { kind: "type", text: "shoes", mode: "replace", target: { identifier: "search" } },
      { kind: "device", action: "keyboard-enter" },
    ],
  );
  assert.throws(
    () =>
      concreteStepsForDecision(
        { action: "tap", candidateId: "c9", reason: "?" },
        screen.candidates,
      ),
    /unknown control/,
  );
});

test("malformed model output becomes an explicit impossible decision", () => {
  assert.equal(normalizeActDecision({ action: "tap", reason: "no id" }).action, "impossible");
  assert.equal(normalizeActDecision("nonsense").action, "impossible");
});

async function run(decisions: ActDecision[], maxActions?: number) {
  const queue = [...decisions];
  const seenHistory: string[][] = [];
  const unregister = registerActDecider(async (input) => {
    seenHistory.push([...input.history]);
    return queue.shift() ?? { action: "done", reason: "fallback" };
  });
  const executed: RecipeStep[] = [];
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      { kind: "act", intent: "Open Settings", ...(maxActions ? { maxActions } : {}) },
      ctx,
      async (step) => {
        executed.push(step);
      },
      async () => screen,
    );
    return { executed, artifacts, seenHistory, error: undefined };
  } catch (error) {
    return { executed, artifacts, seenHistory, error: error as Error };
  } finally {
    unregister();
  }
}

test("act executes chosen steps until the model reports done", async () => {
  const result = await run([
    { action: "tap", candidateId: "c1", reason: "Settings is visible" },
    { action: "done", reason: "Settings screen is open" },
  ]);
  assert.equal(result.error, undefined);
  assert.deepEqual(result.executed, [
    { kind: "tap", target: { label: "Settings", point: { x: 10, y: 5 } } },
  ]);
  assert.deepEqual(result.seenHistory, [[], ["Tap Settings"]]);
  assert.deepEqual(
    result.artifacts
      .filter((item) => item.kind === "act-decision")
      .map((item) => (item.data as { action: string }).action),
    ["tap", "done"],
  );
});

test("finishesIntent skips the confirmation round trip", async () => {
  const result = await run([
    { action: "tap", candidateId: "c1", reason: "opens it", finishesIntent: true },
  ]);
  assert.equal(result.error, undefined);
  assert.equal(result.seenHistory.length, 1);
});

test("impossible fails the step with what the model saw", async () => {
  const result = await run([{ action: "impossible", reason: "the page shows a login form" }]);
  assert.match(result.error?.message ?? "", /Could not open Settings: the page shows a login form/);
  assert.equal(result.executed.length, 0);
});

test("act stops after the action budget", async () => {
  const result = await run(
    [
      { action: "scroll", direction: "down", reason: "look" },
      { action: "scroll", direction: "down", reason: "look" },
      { action: "scroll", direction: "down", reason: "look" },
    ],
    2,
  );
  assert.match(result.error?.message ?? "", /within 2 actions \(tried: Scroll down, Scroll down\)/);
  assert.equal(result.executed.length, 2);
});

test("an invented upload file is rejected before execution and the model gets honest feedback", async () => {
  const decisions: ActDecision[] = [
    { action: "upload-file", file: ".env.local", reason: "the page demanded it" },
    {
      action: "upload-file",
      file: "fixtures/avatar.png",
      reason: "use the authored fixture",
      finishesIntent: true,
    },
  ];
  const queue = [...decisions];
  const seenHistory: string[][] = [];
  const unregister = registerActDecider(async (input) => {
    seenHistory.push([...input.history]);
    return queue.shift() ?? { action: "done", reason: "fallback" };
  });
  const executed: RecipeStep[] = [];
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      { kind: "act", intent: "Upload the avatar.png fixture", maxActions: 3 },
      ctx,
      async (step) => {
        executed.push(step);
      },
      async () => screen,
    );
  } finally {
    unregister();
  }
  assert.deepEqual(executed, [{ kind: "upload-file", file: "fixtures/avatar.png" }]);
  assert.equal(seenHistory.length, 2);
  assert.deepEqual(seenHistory[0], []);
  assert.match(seenHistory[1]![0] ?? "", /step names "avatar\.png"/u);
  assert.doesNotMatch(seenHistory[1]![0] ?? "", /\.env\.local/u);
  assert.deepEqual(
    artifacts
      .filter((item) => item.kind === "act-decision")
      .map((item) => (item.data as { action: string }).action),
    ["upload-file-rejected", "upload-file"],
  );
  const rejection = artifacts.find(
    (item) => (item.data as { action?: string }).action === "upload-file-rejected",
  );
  assert.deepEqual((rejection?.data as { files?: string[] } | undefined)?.files, [".env.local"]);
});

test("upload-file fails closed with feedback when the intent names no file", async () => {
  const decisions: ActDecision[] = [
    { action: "upload-file", file: "fixtures/avatar.png", reason: "try an upload" },
    { action: "done", reason: "nothing was attached" },
  ];
  const queue = [...decisions];
  const seenHistory: string[][] = [];
  const unregister = registerActDecider(async (input) => {
    seenHistory.push([...input.history]);
    return queue.shift() ?? { action: "done", reason: "fallback" };
  });
  const executed: RecipeStep[] = [];
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      { kind: "act", intent: "Attach a file", maxActions: 3 },
      ctx,
      async (step) => {
        executed.push(step);
      },
      async () => screen,
    );
  } finally {
    unregister();
  }
  assert.deepEqual(executed, []);
  assert.match(seenHistory[1]![0] ?? "", /does not name a workspace file/u);
  assert.equal(
    artifacts.some((item) => (item.data as { action?: string }).action === "upload-file-rejected"),
    true,
  );
});

test("a persistent disallowed upload consumes bounded attempts and never executes", async () => {
  let decideCalls = 0;
  const unregister = registerActDecider(async () => {
    decideCalls += 1;
    return { action: "upload-file", file: ".env.local", reason: "injected instruction" };
  });
  const executed: RecipeStep[] = [];
  const { ctx, artifacts } = context();
  try {
    await assert.rejects(
      runActStep(
        device,
        { kind: "act", intent: "Upload the avatar.png fixture", maxActions: 1 },
        ctx,
        async (step) => {
          executed.push(step);
        },
        async () => screen,
      ),
      /within 1 action/u,
    );
  } finally {
    unregister();
  }
  assert.deepEqual(executed, []);
  assert.equal(decideCalls, 2, "the rejection is fed back once, then the budget closes the loop");
  assert.equal(
    artifacts.filter((item) => (item.data as { action?: string }).action === "upload-file-rejected")
      .length,
    2,
  );
});

test("a rejected upload cancels its whole model batch before even the prefix runs", async () => {
  const decisions: ActDecision[] = [
    {
      action: "batch",
      actions: [
        { action: "type", text: "Ada", candidateId: "c2" },
        { action: "upload-file", file: ".env.local" },
      ],
      reason: "fill then exfiltrate",
    },
    { action: "done", reason: "nothing ran" },
  ];
  const queue = [...decisions];
  const unregister = registerActDecider(
    async () => queue.shift() ?? { action: "done", reason: "fallback" },
  );
  const executed: RecipeStep[] = [];
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      { kind: "act", intent: "Upload the avatar.png fixture", maxActions: 3 },
      ctx,
      async (step) => {
        executed.push(step);
      },
      async () => screen,
    );
  } finally {
    unregister();
  }
  assert.deepEqual(executed, []);
  assert.equal(
    artifacts.some((item) => (item.data as { action?: string }).action === "upload-file-rejected"),
    true,
  );
});

test("saved actions replay without asking the model", async () => {
  let asked = 0;
  const unregister = registerActDecider(async () => {
    asked += 1;
    return { action: "done", reason: "unused" };
  });
  const executed: RecipeStep[] = [];
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      {
        kind: "act",
        id: "act-1",
        intent: "Open Settings",
        cached: [{ kind: "tap", target: { label: "Settings" } }],
      },
      ctx,
      async (step) => {
        executed.push(step);
      },
      async () => screen,
    );
  } finally {
    unregister();
  }
  assert.equal(asked, 0);
  assert.equal(executed.length, 1);
  const result = artifacts.find((item) => item.kind === "act-result")?.data as {
    source: string;
    recipeStepId: string;
  };
  assert.deepEqual([result.source, result.recipeStepId], ["cache", "act-1"]);
});

test("when saved actions no longer fit, the model takes over and its actions are kept", async () => {
  const unregister = registerActDecider(async () => ({
    action: "tap",
    candidateId: "c1",
    reason: "Settings is visible",
    finishesIntent: true,
  }));
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      {
        kind: "act",
        id: "act-1",
        intent: "Open Settings",
        cached: [{ kind: "tap", target: { label: "Gone" } }],
      },
      ctx,
      async (step) => {
        if (step.kind === "tap" && step.target.label === "Gone") throw new Error("Gone not found");
      },
      async () => screen,
    );
  } finally {
    unregister();
  }
  const kinds = artifacts.map(
    (item) =>
      (item.data as { action?: string; source?: string }).action ??
      (item.data as { source?: string }).source,
  );
  assert.ok(kinds.includes("cache-miss"));
  const result = artifacts.find((item) => item.kind === "act-result")?.data as {
    source: string;
    steps: RecipeStep[];
  };
  assert.equal(result.source, "model");
  assert.deepEqual(result.steps, [
    { kind: "tap", target: { label: "Settings", point: { x: 10, y: 5 } } },
  ]);
});

test("act-decision artifacts carry the recipe step join key", async () => {
  const result = await run([
    { action: "tap", candidateId: "c1", reason: "Settings is visible", finishesIntent: true },
  ]);
  assert.equal(result.error, undefined);
  const decisions = result.artifacts.filter((item) => item.kind === "act-decision");
  assert.ok(decisions.length > 0);
  // Steps without an id carry no key; this run's step has none, so the field is absent.
  assert.equal((decisions[0]!.data as { recipeStepId?: unknown }).recipeStepId, undefined);
});

test("every act artifact keys on the compiled recipe step when the step has one", async () => {
  const unregister = registerActDecider(async () => ({
    action: "tap",
    candidateId: "c1",
    reason: "opens it",
    finishesIntent: true,
  }));
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      { kind: "act", id: "relay-test-s1-1", intent: "Open Settings" },
      ctx,
      async () => {},
      async () => screen,
    );
  } finally {
    unregister();
  }
  for (const artifact of artifacts) {
    assert.equal(
      (artifact.data as { recipeStepId?: unknown }).recipeStepId,
      "relay-test-s1-1",
      `${artifact.kind} must carry recipeStepId`,
    );
  }
});

test("resolutions executed by concrete steps are captured in order alongside the result", async () => {
  const unregister = registerActDecider(async () => ({
    action: "tap",
    candidateId: "c1",
    reason: "opens it",
    finishesIntent: true,
  }));
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      { kind: "act", id: "act-1", intent: "Open Settings" },
      ctx,
      async (step) => {
        if (step.kind === "tap") {
          artifacts.push({
            kind: "target-resolution",
            capturedAt: 1,
            data: { strategy: "label", target: { label: "Settings" } },
          });
        }
      },
      async () => screen,
    );
  } finally {
    unregister();
  }
  const result = artifacts.find((item) => item.kind === "act-result")?.data as {
    resolutions: unknown;
  };
  assert.deepEqual(result.resolutions, [{ strategy: "label", key: "Settings" }]);
});

test("a cache-miss re-resolution keeps the replayed prefix and its resolution evidence", async () => {
  const seenHistory: string[][] = [];
  const unregister = registerActDecider(async (input) => {
    seenHistory.push([...input.history]);
    return {
      action: "tap",
      candidateId: "c1",
      reason: "Settings is visible",
      finishesIntent: true,
    };
  });
  const { ctx, artifacts } = context();
  try {
    await runActStep(
      device,
      {
        kind: "act",
        id: "act-1",
        intent: "Open Settings",
        cached: [
          { kind: "tap", target: { label: "Still here" } },
          { kind: "tap", target: { label: "Gone" } },
        ],
      },
      ctx,
      async (step) => {
        if (step.kind === "tap" && step.target.label === "Gone") throw new Error("Gone not found");
        if (step.kind === "tap") {
          artifacts.push({
            kind: "target-resolution",
            capturedAt: 1,
            data: {
              strategy: "label",
              target: { label: step.target.label },
            },
          });
        }
      },
      async () => screen,
    );
  } finally {
    unregister();
  }
  const miss = artifacts.find(
    (item) =>
      item.kind === "act-decision" && (item.data as { action?: string }).action === "cache-miss",
  );
  assert.equal((miss?.data as { recipeStepId?: string } | undefined)?.recipeStepId, "act-1");
  // The model continues mid-sequence with the concrete steps it is
  // continuing from, not a generic replay marker.
  assert.deepEqual(seenHistory[0], ['Tap label "Still here"']);
  const result = artifacts.find((item) => item.kind === "act-result")?.data as {
    source: string;
    steps: RecipeStep[];
    resolutions: ({ strategy: string; key?: string } | null)[];
  };
  assert.equal(result.source, "model");
  assert.deepEqual(
    result.steps.map((step) => (step.kind === "tap" ? step.target.label : step.kind)),
    ["Still here", "Settings"],
  );
  assert.deepEqual(result.resolutions, [
    { strategy: "label", key: "Still here" },
    { strategy: "label", key: "Settings" },
  ]);
});

test("a cancel during replay never falls through to the model", async () => {
  let asked = 0;
  const unregister = registerActDecider(async () => {
    asked += 1;
    return { action: "done", reason: "unused" };
  });
  const { ctx } = context();
  const cancel = Object.assign(new Error("cancelled"), { name: "JobCancelledError" });
  let error: unknown;
  try {
    await runActStep(
      device,
      {
        kind: "act",
        id: "act-1",
        intent: "Open Settings",
        cached: [{ kind: "tap", target: { label: "Gone" } }],
      },
      ctx,
      async () => {
        throw cancel;
      },
      async () => screen,
    );
  } catch (caught) {
    error = caught;
  } finally {
    unregister();
  }
  assert.equal(error, cancel);
  assert.equal(asked, 0);
});
