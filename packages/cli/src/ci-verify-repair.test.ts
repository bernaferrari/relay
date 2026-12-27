import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  approveAppMapProposal,
  campaignRepairProposal,
  compileAppMapTest,
  submitAppMapProposal,
} from "@relay/core";
import type { AppMap, CampaignRepairTarget, Screen } from "@relay/protocol";
import type { RunTestSnapshot } from "@relay/workflows";
import { runCiCommand } from "./ci-command.js";
import { parseEverydayCommand } from "./everyday-commands.js";
import type { Verdict } from "./everyday-format.js";
import { ExitCode, UsageError } from "./errors.js";
import { CliOutput } from "./output.js";

const scope = {
  organizationId: "org",
  projectId: "project",
  appMapId: "shop",
  createdAt: 1,
  updatedAt: 1,
};
const screen = (id: string, char: string): Screen => ({
  ...scope,
  id,
  title: id,
  identity: { schemaVersion: 1, fingerprint: char.repeat(64) },
  variantIds: [],
});

function fixture() {
  const cart = screen("cart", "a");
  const map: AppMap = {
    ...scope,
    schemaVersion: 1,
    id: "shop",
    name: "Shop",
    revision: 7,
    notes: {},
    groups: {},
    screens: { home: screen("home", "b"), cart },
    screenVariants: {},
    caseStacks: {},
    variables: {},
    combines: {},
    routines: {},
    flows: {},
    runs: {},
    targetResults: {},
    proposals: {},
    activity: {},
    connections: {
      open: {
        ...scope,
        id: "open",
        fromScreenId: "home",
        destination: { kind: "screen", screenId: "cart" },
        label: "Cart",
        state: "ready",
        actions: [{ id: "tap", kind: "tap", target: { label: "Cart" } }],
        navigation: {
          targetAlternatives: [{ kind: "accessibility", label: "Cart" }],
          expectedDestination: {
            screenId: "cart",
            identity: cart.identity!,
            evidenceIds: ["frame"],
          },
        },
      },
    },
    tests: {
      smoke: {
        ...scope,
        id: "smoke",
        name: "Checkout",
        kind: "scenario",
        intentSchemaVersion: 1,
        steps: [
          {
            id: "visit",
            kind: "instruction",
            intent: "Visit cart",
            binding: { status: "resolved", kind: "connections", connectionIds: ["open"] },
          },
          {
            id: "validate",
            kind: "validation",
            intent: "The cart is visible",
            binding: {
              status: "resolved",
              kind: "recipe-step",
              step: { kind: "expect", target: { identifier: "cart-title" }, condition: "visible" },
            },
          },
        ],
      },
    },
  };
  const selector = { identifier: "cart-button" };
  const target: CampaignRepairTarget = {
    schemaVersion: 1,
    id: "source:visit",
    status: "pending",
    defaultAction: "continue-and-report",
    source: {
      runId: "source",
      runInputDigest: "digest",
      checkId: "visit",
      checkTitle: "Cart",
      action: "open",
      capturedAt: 5,
      appMapId: map.id,
      appMapRevision: 7,
      testId: "smoke",
    },
    expected: { transitionId: "open" },
    observed: {
      error: "Old control missed",
      navigationRepair: {
        connectionId: "open",
        beforeSelector: { label: "Cart" },
        currentSelector: selector,
        attempts: [],
      },
    },
    evidence: {
      result: {},
      frames: [{ index: 0, path: "runs/source/cart.png", caption: "failed", capturedAt: 5 }],
    },
    lineage: { sourceRunId: "source", priorAttempts: [] },
    actions: [],
  };
  const proposal = campaignRepairProposal({
    map,
    targets: [target],
    proposalId: "repair-1",
    actorId: "ci",
    at: 10,
    request: {
      kind: "retarget",
      runId: "source",
      checkId: "visit",
      selector,
      reason: "Observed control",
    },
  });
  const pending = submitAppMapProposal(
    map,
    proposal,
    {
      eventId: "submit",
      actorId: "human:test",
      actorKind: "human",
      expectedRevision: 7,
      at: 10,
    },
    { allowServerRepair: true },
  );
  const approved = approveAppMapProposal(pending, proposal.id, {
    eventId: "accept",
    actorId: "human:reviewer",
    actorKind: "human",
    expectedRevision: 8,
    at: 11,
  });
  const source = compileAppMapTest(map, map.tests.smoke!).plan;
  const current = compileAppMapTest(approved, approved.tests.smoke!).plan;
  const snapshot: RunTestSnapshot = {
    schemaVersion: 1,
    kind: "run-test",
    title: "Checkout",
    phase: "succeeded",
    version: "v1",
    progress: { label: "Done" },
    allowedNextActions: [],
    problems: [],
    evidenceRefs: [],
    execution: { jobId: "job", runId: "fresh" },
    frozen: {
      appMapId: map.id,
      testId: "smoke",
      appMapRevision: approved.revision,
      planDigest: "digest",
      target: { kind: "device", platform: "ios", targetId: "phone" },
    },
  };
  const verdict: Verdict = {
    runId: "fresh",
    title: "Checkout",
    status: "passed",
    summary: "Passed",
    steps: [
      { id: "visit", title: "Cart", status: "passed" },
      { id: "validate", title: "Visible", status: "passed", kind: "check" },
    ],
  };
  const replacement = {
    kind: "navigation-repair-proposal",
    capturedAt: 4,
    data: target.observed.navigationRepair,
  };
  const tap = { kind: "target-resolution", capturedAt: 21, data: { target: selector } };
  const results = [
    {
      kind: "campaign-check-result",
      data: { id: "visit", status: "passed", startedAt: 20, finishedAt: 22 },
    },
  ];
  const substitutions: (typeof replacement)[] = [];
  const starts: string[] = [];
  const invoke = async (id: string, input: Record<string, unknown>) => {
    if (id === "app-map.list") return { appMaps: [approved] };
    if (id === "run.verdict.get") return { verdict };
    if (id !== "run.get") throw new Error("Unexpected " + id);
    if (input.runId === "source")
      return {
        run: {
          id: "source",
          artifacts: [
            { kind: "app-map-test-plan", data: source },
            replacement,
            {
              kind: "campaign-check-result",
              data: { id: "visit", status: "failed", startedAt: 3, finishedAt: 5 },
            },
          ],
        },
      };
    return {
      run: {
        id: "fresh",
        outcome: "passed",
        artifacts: [
          { kind: "app-map-test-plan", data: current },
          tap,
          ...results,
          ...substitutions,
        ],
      },
    };
  };
  const run = (files: { output?: string; junit?: string } = {}) =>
    runCiCommand({
      options: { app: map.id, tests: [], verifyRepair: proposal.id, ...files },
      client: {
        invoke: (id, input) => invoke(id, input as Record<string, unknown>),
        events: async () => {},
      },
      invoke,
      actorId: "ci",
      env: {},
      output: new CliOutput("human", true, process),
      human: true,
      signal: new AbortController().signal,
      pollIntervalMs: 1,
      runTest: async (request) => {
        starts.push(request.testId);
        assert.deepEqual(request.revision, { exact: 9 });
        return snapshot;
      },
    });
  return {
    run,
    approved,
    proposal: approved.proposals[proposal.id]!,
    starts,
    current,
    source,
    snapshot,
    verdict,
    results,
    replacement,
    substitutions,
    tap,
  };
}

test("verifies one approved retarget with real proposal operations and frozen compiled plans", async () => {
  const f = fixture();
  const result = await f.run();
  assert.deepEqual(f.starts, ["smoke"]);
  assert.equal(result.report.repairVerification?.status, "verified", result.text);
  assert.equal(result.exitCode, ExitCode.success);
  assert.deepEqual(result.report.repairVerification?.sourceCheckIds, ["visit"]);
  assert.equal(result.report.repairVerification?.runId, "fresh");
  assert.match(result.text, /repair-1 .*revision 9 .*verified/u);
});

test("refuses stale, unapproved, reverted, unrelated, assertion-changing or inconsistent repairs before dispatch", async () => {
  for (const edit of [
    (f: ReturnType<typeof fixture>) => f.approved.revision++,
    (f: ReturnType<typeof fixture>) => (f.approved.tests.smoke!.updatedAt = 11),
    (f: ReturnType<typeof fixture>) => (f.proposal.status = "pending" as const),
    (f: ReturnType<typeof fixture>) => (f.proposal.repair!.reverted = { actorId: "human", at: 15 }),
    (f: ReturnType<typeof fixture>) => (f.proposal.repair!.kind = "disable" as const),
    (f: ReturnType<typeof fixture>) => (f.proposal.repair!.sourceCheckIds = ["other"]),
    (f: ReturnType<typeof fixture>) => f.source.appMapRevision++,
    (f: ReturnType<typeof fixture>) => (f.replacement.capturedAt = 9),
    (f: ReturnType<typeof fixture>) =>
      f.proposal.changes.push({ kind: "test.edit", testId: "smoke", edits: [] }),
    (f: ReturnType<typeof fixture>) =>
      (f.approved.connections.open!.navigation!.expectedDestination.screenId = "home"),
  ]) {
    const f = fixture();
    edit(f);
    await assert.rejects(f.run(), { exitCode: ExitCode.blocked });
    assert.deepEqual(f.starts, []);
  }
});

test("a nominal pass with missing checks, a changed assertion, another fallback or wrong run blocks the gate", async () => {
  for (const edit of [
    (f: ReturnType<typeof fixture>) => f.results.pop(),
    (f: ReturnType<typeof fixture>) => f.verdict.steps.pop(),
    (f: ReturnType<typeof fixture>) => (f.tap.capturedAt = 100),
    (f: ReturnType<typeof fixture>) => (f.results[0]!.data.status = "failed"),
    (f: ReturnType<typeof fixture>) => f.current.recipes[f.current.rootRecipeId]!.steps.pop(),
    (f: ReturnType<typeof fixture>) => f.substitutions.push(f.replacement),
    (f: ReturnType<typeof fixture>) => f.snapshot.frozen!.appMapRevision++,
    (f: ReturnType<typeof fixture>) => (f.verdict.runId = "source"),
    (f: ReturnType<typeof fixture>) => (f.current.test.id = "other"),
  ]) {
    const f = fixture();
    edit(f);
    const result = await f.run();
    assert.equal(result.report.repairVerification?.status, "incomplete", result.text);
    assert.equal(result.exitCode, ExitCode.blocked);
    assert.equal(result.report.totals.blocked, 1);
  }
});

test("incomplete verification is visible in JSON and JUnit and review and product failure keep their exit codes", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-check-"));
  try {
    const files = { output: join(dir, "report.json"), junit: join(dir, "report.xml") };
    const f = fixture();
    f.results.pop();
    await f.run(files);
    assert.equal(
      JSON.parse(await readFile(files.output, "utf8")).repairVerification.status,
      "incomplete",
    );
    assert.match(await readFile(files.junit, "utf8"), /error type="blocked"/u);
    f.snapshot.review = { pending: 1, decided: 0 };
    assert.equal((await f.run()).exitCode, ExitCode.verificationIncomplete);
    f.verdict.status = "failed";
    const failed = await f.run();
    assert.equal(failed.exitCode, ExitCode.testFailed);
    assert.equal(failed.report.repairVerification?.status, "failed");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("verification cannot change selection, submit another proposal or repeat actions", () => {
  const argv = ["ci", "Shop", "--verify-repair", "repair-1"];
  assert.equal(parseEverydayCommand(argv)?.verb, "ci");
  for (const flags of [
    ["--shard", "1/1"],
    ["--test", "Other"],
    ["--propose-repairs"],
    ["--reproduce-failures"],
  ])
    assert.throws(() => parseEverydayCommand([...argv, ...flags]), UsageError);
  assert.throws(() => parseEverydayCommand(["tests", "--verify-repair", "repair-1"]), UsageError);
});
