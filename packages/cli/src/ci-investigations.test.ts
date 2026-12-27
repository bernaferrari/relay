import test from "node:test";
import assert from "node:assert/strict";
import { parseEverydayCommand } from "./everyday-commands.js";
import { parsePoolOptions, shardSuite } from "./ci-pool.js";
import { tokenize } from "./cli-argv.js";
import { canReproduce, investigateSuite } from "./ci-investigations.js";
import type { Verdict } from "./everyday-format.js";

const failure: Verdict = {
  runId: "one",
  status: "failed",
  summary: "Check failed",
  title: "Order total",
  steps: [
    {
      id: "one",
      kind: "check",
      title: "Check total",
      status: "failed",
      expected: "$10",
      saw: "$9",
    },
  ],
};

test("25-test suite groups common outages, preserves independent failures and distinguishes inconclusive repeats", () => {
  const outage = {
    ...failure,
    status: "blocked" as const,
    steps: [],
    reason: "ACCOUNT_NEEDS_RELOGIN",
  };
  const groups = investigateSuite("shop", [
    ...Array.from({ length: 20 }, (_, i) => ({
      testId: "signin-" + i,
      verdict: { ...outage, runId: "blocked-" + i },
    })),
    ...[
      failure,
      { ...failure, runId: "two" },
      { ...failure, runId: "three", steps: [{ ...failure.steps[0]!, saw: "$11" }] },
      outage,
    ].map((repeat, i) => ({ testId: "cart-" + i, verdict: failure, repeat })),
    { testId: "pay", verdict: { ...failure, reason: "Button Pay not found" } },
  ]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0]?.kind, "authentication");
  assert.equal(groups[0]?.cases.length, 20);
  assert.equal(groups[2]?.kind, "selector");
  assert.deepEqual(
    groups[1]?.cases.map((item) => item.repeat?.outcome),
    ["inconclusive", "matched", "changed", "inconclusive"],
  );
  assert.equal(canReproduce(outage), false);
  assert.equal(canReproduce({ ...outage, status: "failed" }), false);
  assert.equal(canReproduce({ ...failure, status: "cancelled" }), false);
  assert.equal(canReproduce({ ...failure, runId: "" }), false);
});

test("empty evidence never groups unrelated failures", () => {
  const groups = investigateSuite(
    "shop",
    ["a", "b"].map((testId) => ({ testId, verdict: { ...failure, steps: [] } })),
  );
  assert.equal(groups.length, 2);
});

test("disjoint sharding covers the suite exactly once across hosts with different list orders", () => {
  const tests = Array.from({ length: 25 }, (_, i) => ({ name: "Test " + i }));
  const union = [1, 2, 3].flatMap((index) =>
    shardSuite(index === 2 ? [...tests].reverse() : tests, { index, count: 3 }),
  );
  assert.equal(union.length, tests.length);
  assert.deepEqual(new Set(union), new Set(tests));
  assert.throws(
    () => shardSuite([{ name: "duplicate" }, { name: "duplicate" }], { index: 1, count: 2 }),
    /unique/u,
  );
});

test("CI validates worker, source and repeat options before starting or applying files", () => {
  const args = [
    "ci",
    "shop",
    "--workers",
    "3",
    "--shard",
    "1/3",
    "--commit",
    "abcdeff",
    "--cold",
    "--reproduce-failures",
  ];
  assert.equal(parseEverydayCommand(args)?.verb, "ci");
  assert.deepEqual(parsePoolOptions(tokenize(args)), {
    workers: 3,
    shard: { index: 1, count: 3 },
    sourceRevision: { vcs: "git", sha: "abcdeff" },
    cold: true,
    reproduceFailures: true,
  });
  for (const flags of [
    ["--shard", "3/2"],
    ["--shard", "0/2"],
    ["--workers", "0"],
    ["--workers", "65"],
    ["--workers", "2.5"],
    ["--build-id", "unbound"],
    ["--commit", "main"],
  ]) {
    assert.throws(() => parseEverydayCommand(["ci", ...flags]));
  }
  assert.throws(() => parseEverydayCommand(["ci", "--shard", "1/2", "--propose-repairs"]));
  assert.throws(() => parseEverydayCommand(["apps", "--reproduce-failures"]));
});

test("reviewed repairs use only recorded successful selectors for this test and revision", async () => {
  const { proposeCiRepairs } = await import("./ci-repair.js");
  const groups = investigateSuite("app", [{ testId: "test", verdict: failure }]);
  const source = {
    runId: "one",
    checkId: "checkout",
    appMapId: "app",
    appMapRevision: 2,
    testId: "test",
  };
  const proposals: Record<string, unknown>[] = [];
  const replacement = { identifier: "checkout-next" };
  const invoke = async (id: string, input: Record<string, unknown>) => {
    if (id === "run.repair.list")
      return {
        repairs: [
          { source: { ...source, appMapRevision: 3 } },
          { source: { ...source, runId: "foreign" } },
          { source },
          { source },
        ],
      };
    if (id === "run.repair.get")
      return {
        repair: {
          source,
          expected: { transitionId: "to-cart" },
          observed: { navigationRepair: { connectionId: "to-cart", currentSelector: replacement } },
          actions: [{ available: true, kind: "retarget-proposal" }],
        },
      };
    assert.equal(id, "run.repair.propose");
    proposals.push(input);
    return { proposalId: "review-1" };
  };
  const result = await proposeCiRepairs(
    invoke,
    { id: "app", revision: 2 },
    groups,
    new AbortController().signal,
  );
  assert.equal(result.proposals[0]?.proposalId, "review-1");
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0]?.kind, "retarget");
  assert.deepEqual(proposals[0]?.selector, replacement);
  const passedOnRepeat = investigateSuite("app", [
    { testId: "test", verdict: failure, repeat: { ...failure, runId: "two", status: "passed" } },
  ]);
  const skipped = await proposeCiRepairs(
    invoke,
    { id: "app", revision: 2 },
    passedOnRepeat,
    new AbortController().signal,
  );
  assert.equal(skipped.proposals.length, 0);
  const missing = await proposeCiRepairs(
    async () => {
      throw new Error("private details");
    },
    { id: "app", revision: 2 },
    groups,
    new AbortController().signal,
  );
  assert.deepEqual(missing, { status: "incomplete", proposals: [], searchWindow: 500 });
});

test("repair groups matching checks before the first proposal advances the revision", async () => {
  const { proposeCiRepairs } = await import("./ci-repair.js");
  const sources = ["first", "second", "third"].map((checkId) => ({
    runId: "one",
    checkId,
    appMapId: "app",
    appMapRevision: 2,
    testId: "test",
  }));
  const sent: Record<string, unknown>[] = [];
  const result = await proposeCiRepairs(
    async (id, input) => {
      if (id === "run.repair.list") return { repairs: sources.map((source) => ({ source })) };
      if (id === "run.repair.get")
        return {
          repair: {
            source: sources.find((source) => source.checkId === input.checkId),
            expected: { transitionId: "cart" },
            observed: {
              navigationRepair: {
                connectionId: "cart",
                currentSelector: {
                  identifier: input.checkId === "third" ? "other" : "replacement",
                },
              },
            },
            actions: [{ kind: "retarget-proposal", available: true }],
          },
        };
      assert.equal(id, "run.repair.propose");
      sent.push(input);
      return { proposalId: "one-edit" };
    },
    { id: "app", revision: 2 },
    investigateSuite("app", [{ testId: "test", verdict: failure }]),
    new AbortController().signal,
  );
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0]?.equivalentTargets, [{ runId: "one", checkId: "second" }]);
  assert.equal(result.proposals.find((item) => item.checkId === "third")?.status, "deferred");
});
