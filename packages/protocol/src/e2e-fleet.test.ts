import assert from "node:assert/strict";
import { test } from "node:test";
import { fleetOutputSchemas } from "./e2e-fleet.js";
import { operationDefinition } from "./operations.js";

test("the fleet operation accepts only deliberate, current operator decisions", () => {
  const descriptor = operationDefinition("e2e.fleet.command");
  assert.equal(descriptor.minimumRole, "admin");
  assert.equal(descriptor.idempotency, "none");
  assert.equal(descriptor.confirmation, "confirm");
  const input = descriptor.input;
  const hold = {
    action: "acknowledge",
    worker: "west",
    jobId: "west-2",
    index: 1,
    expectedUpdatedAt: 3,
    confirmStopped: true,
  };
  const review = {
    action: "review",
    id: "f".repeat(64),
    jobId: "west-2",
    owner: "qa",
    decision: "assign",
    expectedOwner: null,
    expectedUpdatedAt: 4,
  };
  for (const command of [
    hold,
    review,
    { action: "drain", worker: "west", expectedRevision: 0 },
    { action: "cancel", jobId: "west", digest: "a".repeat(64) },
  ]) {
    assert.deepEqual(input.parse({ command }), { command });
  }
  for (const command of [
    { ...hold, confirmStopped: false },
    { ...hold, expectedUpdatedAt: undefined },
    { ...hold, index: 0 },
    { ...hold, recoveryId: "ANY" },
    { ...review, owner: "contact@example.org" },
    { ...review, expectedOwner: undefined },
    { ...review, expectedUpdatedAt: Infinity },
    { ...review, token: "secret" },
    { ...review, url: "https://untrusted.invalid" },
    { ...review, file: "/tmp/operator.json" },
    { action: "drain", worker: "west" },
    { action: "enable", worker: "west", expectedRevision: -1 },
    { action: "cancel", jobId: "west" },
    { action: "cancel", jobId: "../../home", digest: "a".repeat(64) },
    { action: "submit" },
    { action: "poll" },
    { action: "evidence" },
    { action: "manifest" },
    { action: "events" },
    { action: "begin" },
    null,
    [],
  ]) {
    assert.throws(() => input.parse({ command }));
  }
});

test("the fleet projection rejects secret-bearing and raw evidence fields", () => {
  const { input, output } = operationDefinition("e2e.fleet.status");
  for (const arg of [
    { path: "/private/viewer.json" },
    { url: "http://server" },
    { operator: true },
  ]) {
    assert.throws(() => input.parse(arg));
  }
  const snapshot = { now: 10, workers: [], jobs: [], incidents: [] };
  const worker = { id: "mini", targets: ["macOS"], seenAt: null, online: false, draining: false };
  for (const extra of [
    { session: "private" },
    { lease: "private" },
    { token: "private" },
    { pins: {} },
    { report: "private" },
  ]) {
    assert.throws(() =>
      output.parse({
        mode: "viewer",
        snapshot: { ...snapshot, workers: [{ ...worker, ...extra }] },
      }),
    );
  }
  assert.throws(() => output.parse({ mode: "viewer", snapshot: { ...snapshot, plan: {} } }));
  assert.throws(() => output.parse({ mode: "unconfigured", snapshot }));
  assert.throws(() => output.parse({ mode: "admin", snapshot }));
});

test("verified passing counts belong to completed batches and match the batch verdict", () => {
  const output = fleetOutputSchemas["e2e.fleet.status"];
  const valid = (state: string, passedTests?: number) =>
    output.safeParse({
      mode: "viewer",
      snapshot: {
        now: 8,
        workers: [],
        incidents: [],
        jobs: [
          {
            id: "nightly",
            target: "mac",
            createdAt: 1,
            deadline: 40,
            tests: 5,
            digest: "1".repeat(64),
            status: "failed",
            shards: [{ index: 1, state, tests: 5, updatedAt: 7, passedTests }],
          },
        ],
      },
    }).success;
  assert.ok(valid("failed", 4));
  assert.ok(valid("failed", 0));
  assert.ok(valid("failed"));
  assert.ok(valid("passed", 5));
  assert.ok(!valid("passed", 4));
  assert.ok(!valid("failed", 5));
  assert.ok(!valid("failed", -1));
  assert.ok(!valid("running", 1));
  assert.ok(!valid("failed", 6));
});
