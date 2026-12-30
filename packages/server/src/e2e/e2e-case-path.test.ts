import assert from "node:assert/strict";
import test from "node:test";
import type { TraceStep } from "@relay/core";
import { e2eExecutionSchema, maxE2EActionsPerStep, maxE2EStepsPerCase } from "@relay/protocol";
import { casePath } from "./e2e-case-path.js";

function step(title: string, overrides: Partial<TraceStep> = {}): TraceStep {
  return {
    id: "step",
    index: 0,
    attempt: 1,
    title,
    kind: "Verify",
    tone: "pass",
    glyphs: [],
    frames: [],
    log: "private log",
    status: "ok",
    startedAt: 0,
    durationMs: 0,
    ...overrides,
  };
}

test("only the last attempt contributes ordered names, even for reused labels and a failed check", () => {
  const steps = [
    step("test.step · Previous run", { status: "error" }),
    step("test.step · Open item", { attempt: 2 }),
    step('locator.fill · getByRole("textbox", "private selector")', { attempt: 2 }),
    step("test.step · Back", { attempt: 2, durationMs: 1.5 }),
    step("test.step · Open item", { attempt: 2, durationMs: 2, status: "error" }),
    step("expect.toBeVisible · private", { attempt: 2, status: "error" }),
  ];
  assert.deepEqual(casePath({ steps, attempts: 2, durationMs: 18 }, 128), {
    stepsKind: "named",
    durationMs: 18,
    steps: [
      { label: "Open item", status: "passed", durationMs: 0 },
      { label: "Back", status: "passed", durationMs: 1.5 },
      { label: "Open item", status: "failed", durationMs: 2 },
    ],
  });
  assert.deepEqual(casePath({ steps, attempts: 3 }, 128).steps, []);
});

test("plain actions preserve status without publishing selectors, input values, source paths or logs", () => {
  const steps = [
    step("locator.fill · secret input", { attempt: undefined }),
    step("opaque private API · /Users/name", {
      status: undefined,
      log: '{"status":"skipped","label":"secret"}',
    }),
    step("expect.toBeVisible · private label", { status: undefined, durationMs: -1 }),
    step("locator.click · private argument", { status: "error", durationMs: NaN }),
  ];
  assert.deepEqual(casePath({ steps, attempts: 1, durationMs: Infinity }, 128), {
    stepsKind: "actions",
    steps: [
      { label: "Fill field", status: "passed", durationMs: 0 },
      { label: "Action", status: "skipped", durationMs: 0 },
      { label: "Check visibility", status: "incomplete" },
      { label: "Click", status: "failed" },
    ],
  });
});

test("named labels must be short headings without paths, expressions, credentials or multiline logs", () => {
  const cases = [
    "",
    "  ",
    "a".repeat(257),
    "Read /Users/private",
    "private\\file",
    "getByText('private')",
    "private\nlog",
    "token=private",
    "Bearer private",
    "locator.fill('private')",
  ];
  const path = casePath(
    { steps: cases.map((name) => step("test.step · " + name)), attempts: 1 },
    128,
  );
  assert.equal(path.steps?.length, cases.length);
  assert(path.steps?.every((s) => s.label === "Named step"));
});

test("case and execution caps retain a contiguous prefix, explicitly flag omissions, and bound the wire type", () => {
  const steps = Array.from({ length: maxE2EStepsPerCase + 1 }, (_, i) =>
    step("test.step · Step " + i),
  );
  const run = { steps, attempts: 1 };
  const path = casePath(run, 8192);
  assert.equal(path.steps?.length, maxE2EStepsPerCase);
  assert.equal(path.stepsTruncated, true);
  assert.deepEqual(
    casePath(run, 2).steps?.map((s) => s.label),
    ["Step 0", "Step 1"],
  );
  assert.equal(casePath(run, 0).stepsTruncated, true);
  assert.equal(casePath({ steps: steps.slice(0, 2), attempts: 1 }, 2).stepsTruncated, undefined);
  const wire = (rows: unknown[]) =>
    e2eExecutionSchema.safeParse({
      id: "exec",
      projectId: "project",
      status: "complete",
      startedAt: 1,
      runIds: ["id"],
      logs: "",
      results: [{ runId: "id", title: "Test", status: "succeeded", ...path, steps: rows }],
    }).success;
  assert(wire(path.steps!));
  assert(!wire([...path.steps!, path.steps![0]]));
  assert(!wire([{ ...path.steps![0], log: "private" }]));
  assert(!wire([{ ...path.steps![0], status: "pending" }]));
  assert(wire([{ ...path.steps![0], frameFile: "d".repeat(64) + ".png" }]));
  assert(!wire([{ ...path.steps![0], frameFile: "../private.png" }]));
  assert(!wire([{ ...path.steps![0], frameFile: "data:image/png;base64,abc" }]));
  const nested = { label: "Click", status: "passed", durationMs: 0 };
  assert(wire([{ ...path.steps![0], actions: [nested] }]));
  assert(!wire([{ ...path.steps![0], actions: [{ ...nested, label: "Click private address" }] }]));
  assert(!wire([{ ...path.steps![0], actions: [{ ...nested, source: "private" }] }]));
  assert(!wire([{ ...path.steps![0], actions: Array(maxE2EActionsPerStep + 1).fill(nested) }]));
});

test("named screenshots bind by step and attempt, never by label, prior frame or order alone", () => {
  const group = (id: string) => step("test.step · Open", { id, attempt: 2 });
  const capture = (id: string, parentStepId?: string, attempt = 2) => {
    const frame = {
      path: "frames/" + id.repeat(64) + ".png",
      stepId: id,
      mime: "image/png",
      caption: "private control",
      capturedAt: 1,
      width: 128,
      height: 72,
    };
    return step("app.screenshot · Open", {
      id,
      attempt,
      kind: "Capture",
      frames: [frame],
      log: JSON.stringify({ api: "app.screenshot", parentStepId }),
    });
  };
  const steps = [
    capture("a", "first", 1),
    group("first"),
    capture("b"),
    group("second"),
    capture("c", "second"),
    capture("d", "second"),
    group("third"),
    capture("e", "third"),
    group("fourth"),
    capture("f", "fourth"),
    group("ambiguous"),
    group("ambiguous"),
    capture("1", "ambiguous"),
    group("duplicate"),
    capture("2", "duplicate"),
    capture("2", "duplicate"),
  ];
  const frames = steps.flatMap((s) => s.frames);
  frames.find((f) => f.stepId === "e")!.path = "frames/../../private.png";
  const path = casePath(
    { steps, frames: frames.filter((f) => f.stepId !== "f"), attempts: 2 },
    128,
  );
  assert.deepEqual(
    path.steps?.map((s) => s.frameFile),
    [undefined, "d".repeat(64) + ".png", undefined, undefined, undefined, undefined, undefined],
  );
  assert.doesNotMatch(JSON.stringify(path), /private|frames|stepId/);
  assert.deepEqual(
    casePath({ steps, frames, attempts: 2 }, 1).steps?.map((s) => s.frameFile),
    [undefined],
  );
});

test("ordered child actions retain safe operation kinds, timings and status only on their explicit final-attempt parent", () => {
  const group = (id: string) => step("test.step · Repeated", { id, attempt: 2 });
  const action = (
    id: string,
    api: string,
    parentStepId: string,
    overrides: Partial<TraceStep> = {},
  ) =>
    step(api + " · private locator", {
      id,
      attempt: 2,
      log: JSON.stringify({
        api,
        parentStepId,
        status: "skipped",
        label: "secret request",
        source: "/Users/name",
      }),
      ...overrides,
    });
  const run = {
    attempts: 2,
    steps: [
      action("old", "locator.fill", "one", { attempt: 1 }),
      group("one"),
      action("click", "locator.tap", "one", { durationMs: 43 }),
      group("two"),
      action("other", "custom.secret", "one", { durationMs: -3 }),
      action("check", "expect.toBeHidden", "two", { durationMs: 15007, status: "error" }),
      action("skip", "expect.opaque", "two", { status: undefined }),
      action("orphan", "locator.tap", "invalid"),
      action("unused", "locator.tap", "one", { log: "missing linkage" }),
    ],
  };
  const path = casePath(run, 128);
  assert.deepEqual(
    path.steps?.map((s) => s.actions),
    [
      [
        { label: "Tap", durationMs: 43, status: "passed" },
        { label: "Action", status: "passed" },
      ],
      [
        { label: "Check hidden state", durationMs: 15007, status: "failed" },
        { label: "Check", durationMs: 0, status: "skipped" },
      ],
    ],
  );
  assert.doesNotMatch(JSON.stringify(path), /secret|private|locator|Users|custom|opaque/);
  const limited = casePath(run, 128, 3);
  assert.equal(limited.steps?.[0]?.actionsTruncated, undefined);
  assert.equal(limited.steps?.[1]?.actionsTruncated, true);
  assert.equal(limited.steps?.[1]?.actions?.length, 1);
  assert.equal(limited.stepsTruncated, undefined);
});

test("a long action sequence stays bounded and a late exact screenshot remains linked", () => {
  const file = "e".repeat(64) + ".png";
  const frame = {
    path: "frames/" + file,
    stepId: "last",
    mime: "image/png",
    caption: "private",
    capturedAt: 0,
    width: 24,
    height: 24,
  };
  const steps = [
    step("test.step · Open", { id: "parent" }),
    ...Array.from({ length: maxE2EActionsPerStep }, (_, i) =>
      step("locator.fill · hidden", {
        id: "input-" + i,
        log: JSON.stringify({ api: "locator.fill", parentStepId: "parent" }),
      }),
    ),
    step("app.screenshot · private", {
      id: "last",
      kind: "Capture",
      frames: [frame],
      log: JSON.stringify({ api: "app.screenshot", parentStepId: "parent" }),
    }),
  ];
  for (const budget of [0, 4, maxE2EActionsPerStep, maxE2EActionsPerStep + 1]) {
    const row = casePath({ steps, frames: [frame], attempts: 1 }, 128, budget).steps?.[0];
    assert.equal(row?.actions?.length ?? 0, Math.min(budget, maxE2EActionsPerStep));
    assert.equal(row?.actionsTruncated, true);
    assert.equal(row?.frameFile, file);
  }
});

test("action offsets stay relative to their own step even when earlier actions overlap", () => {
  const parent = step("test.step · Review", { id: "review", startedAt: 1500, durationMs: 500 });
  const action = (id: string, startedAt: number) =>
    step("locator.tap · private", {
      id,
      startedAt,
      durationMs: 150,
      log: JSON.stringify({ api: "locator.tap", parentStepId: "review" }),
    });
  const path = casePath(
    {
      attempts: 1,
      steps: [parent, action("a", 1520), action("b", 1540), action("c", 1499), action("d", 2010)],
    },
    5,
  );
  assert.deepEqual(
    path.steps?.[0]?.actions?.map((a) => a.offsetMs),
    [20, 40, undefined, undefined],
  );
});
