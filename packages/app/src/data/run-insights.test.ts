import {
  projectProductRuns,
  type ProductRunSummary as Run,
  type ProductTestSummary as Test,
} from "@relay/product/catalog";
import { operationDefinition, type RunSummary } from "@relay/protocol";
import { describe, expect, it } from "vitest";
import {
  buildKey,
  buildsForRuns,
  compareFailures,
  coverageRows,
  groupFailures,
} from "./run-insights";

const saved: Test = {
  id: "login",
  appMapId: "app",
  appName: "Store",
  name: "Sign in",
  updatedAt: 1,
  stepCount: 2,
  href: "/tests/login",
  status: "ready",
};
function run(id: string, patch: Partial<Run> = {}): Run {
  return {
    id,
    action: "test",
    identity: { runId: id },
    links: { self: "/runs/" + id },
    appMapId: "app",
    testId: "login",
    platform: "browser",
    status: "succeeded",
    phase: "completed",
    outcome: "passed",
    queuedAt: 10,
    title: "Sign in",
    ...patch,
  };
}
describe("Coverage", () => {
  it("shows missing setups on a selected build without counting another device or an older revision", () => {
    const current = run("current", {
      executionIdentity: { sourceRevision: "abc1234", buildId: "one" },
    });
    const old = run("old", {
      platform: "android",
      executionIdentity: { sourceRevision: "abc1234", buildId: "two" },
    });
    const rows = coverageRows(
      [saved, { ...saved, id: "logout", name: "Logout" }],
      [old, current],
      buildKey(current),
    );
    expect(rows.map((row) => row.state)).toEqual(["not-run", "not-run", "passed"]);
    expect(rows.find((row) => row.platform === "Android")?.run).toBeUndefined();
    expect(buildsForRuns([old, current])).toHaveLength(2);
  });
  it("keeps flaky, unverified, stale and failed executions out of the passing count", () => {
    const runs = [
      run("now", { queuedAt: 40 }),
      run("before", { queuedAt: 25, outcome: "product-failure" }),
      run("first"),
      run("review", { platform: "android", phase: "needs-review" }),
      run("unknown", { platform: "ios", outcome: undefined, phase: "unknown" }),
      run("failure", {
        platform: "ios",
        executionIdentity: { deviceId: "other" },
        outcome: "product-failure",
      }),
    ];
    expect(coverageRows([saved], runs).map((row) => row.state)).toEqual([
      "failed",
      "review",
      "review",
      "flaky",
    ]);
    expect(coverageRows([{ ...saved, updatedAt: 42 }], runs, "", "web")[0]?.state).toBe("stale");
  });
  it("keeps same-name code tests in separate projects distinct without guessing legacy test identities", () => {
    const action = "playwright:" + "f".repeat(32) + ":" + "a".repeat(32);
    const imported = { action, appMapId: undefined, testId: undefined };
    const rows = coverageRows(
      [],
      [
        run("one", imported),
        run("two", imported),
        run("three", { ...imported, action: action.replace("fff", "abc") }),
        run("legacy", { ...imported, action: "e2e:old" }),
      ],
    );
    expect(rows.map((row) => row.history.length)).toEqual([2, 1]);
  });
});

describe("Investigations", () => {
  it("keeps all related runs together on search, without mixing projects, platforms, builds or generic errors", () => {
    const failure = { outcome: "harness-failure" as const, failureSummary: "Sign-in required." };
    const runs = [
      run("one", failure),
      run("two", { ...failure, title: "Payment", testId: "pay" }),
      run("three", { ...failure, appMapId: "other" }),
      run("four", { ...failure, platform: "ios" }),
      run("five", { ...failure, executionIdentity: { sourceRevision: "abcdef0" } }),
      run("six", { ...failure, failureSummary: undefined }),
      run("seven", { ...failure, failureSummary: undefined }),
      run("pass"),
    ];
    expect(groupFailures(runs)).toHaveLength(6);
    expect(groupFailures(runs, "payment")[0]?.runs.map((item) => item.id)).toEqual(["one", "two"]);
    expect(groupFailures(runs, "payment")[0]?.title).toBe("Sign-in interrupted");
  });
});

describe("Failure comparisons", () => {
  const identity = { platform: "browser", deviceId: "chrome", sourceRevision: "abc1234" };
  const same = {
    evidenceComplete: true,
    comparisonKey: "a".repeat(64),
    executionIdentity: identity,
  };
  const failure = run("failed", {
    ...same,
    queuedAt: 5,
    finishedAt: 8,
    outcome: "product-failure",
  });
  const pass = (id: string, start: number, end: number, patch: Partial<Run> = {}) =>
    run(id, { ...same, queuedAt: start, finishedAt: end, ...patch });
  it("selects the closest complete passes outside the failure interval independent of list order", () => {
    const before = pass("before", 3, 4);
    const after = pass("after", 9, 12);
    const results = compareFailures([
      pass("future", 10, 11),
      pass("overlap", 6, 14),
      before,
      pass("past", 1, 2),
      after,
      pass("tie", 8, 9),
      failure,
      pass("concurrent", 2, 5),
    ]);
    expect(results.get(failure.id)).toEqual({ earlier: before, later: after });
  });
  it("never hides a failure behind an unrelated, flaky, incomplete or unreviewed result", () => {
    const runs = [
      pass("partial", 9, 10, { evidenceComplete: false }),
      pass("unproven", 9, 10, { evidenceComplete: undefined }),
      pass("flaky", 9, 10, { flaky: true }),
      pass("revision", 11, 12, { comparisonKey: "b".repeat(64) }),
      pass("missing", 12, 13, { comparisonKey: undefined }),
      pass("review", 13, 14, {
        review: {
          schemaVersion: 1,
          status: "pending",
          capability: "vision",
          requestedAt: 13,
          reason: "Check the page",
        },
      }),
      pass("cancelled", 15, 16, { outcome: "cancelled" }),
      pass("pending", 17, 18, {
        captureSummary: {
          captured: 1,
          missing: 0,
          accepted: 0,
          issue: 0,
          pending: 1,
          needMoreEvidence: 0,
        },
      }),
      ...[
        { deviceId: "safari" },
        { sourceRevision: "def5678" },
        { accountId: "other" },
        { startupMode: "cold" as const },
        { buildId: "other" },
      ].map((patch, i) =>
        pass(String(i), 18, 19, { executionIdentity: { ...identity, ...patch } }),
      ),
    ];
    expect(compareFailures([failure, ...runs]).get(failure.id)).toEqual({});
  });
  it("keeps failures visible across profile, artifact and app version changes through the list contract", () => {
    const sourceRevision = { vcs: "git", sha: "abcdef1", artifactDigest: "artifact-A" } as const;
    const summary = {
      id: "failure",
      action: "app-map:app:test:login",
      comparisonKey: "a".repeat(64),
      status: "error",
      outcome: "product-failure",
      queuedAt: 1,
      finishedAt: 2,
      writtenAt: 3,
      platform: "android",
      serial: "device-1",
      targetProfileId: "pixel",
      appVersion: "1.0",
      sourceRevision,
      frameCount: 0,
      artifactCount: 0,
      artifactBytes: 0,
      storageBytes: 0,
      pinned: false,
      retentionClass: "standard",
    } satisfies RunSummary;
    const passing = {
      ...summary,
      status: "ok",
      evidenceComplete: true,
      outcome: "passed",
      queuedAt: 4,
      finishedAt: 5,
      writtenAt: 6,
    };
    const runs = [
      summary,
      { ...passing, id: "profile", targetProfileId: "tablet" },
      { ...passing, id: "version", appVersion: "1.1" },
      {
        ...passing,
        id: "artifact",
        sourceRevision: { ...sourceRevision, artifactDigest: "artifact-B" },
      },
    ];
    operationDefinition("run.list").output.parse({ runs });
    const projected = projectProductRuns(runs);
    expect(compareFailures(projected).get("failure")).toEqual({});
    const builds = buildsForRuns(projected);
    expect(new Set(builds.map(({ label }) => label)).size).toBe(3);
    expect(new Set(builds.map(({ value }) => value)).size).toBe(3);
    expect(
      coverageRows([saved], projected, buildKey(projected[0]!)).map((row) => row.state),
    ).toEqual(["failed", "passed"]);
    const [matched] = projectProductRuns([{ ...passing, id: "same" }]);
    expect(compareFailures([...projected, matched!]).get("failure")?.later?.id).toBe("same");
  });
  it("requires stable imported identities and an explicit revision to link code tests", () => {
    const code = {
      appMapId: undefined,
      testId: undefined,
      comparisonKey: undefined,
      action: "playwright:" + "a".repeat(32) + ":" + "b".repeat(32),
    };
    const first = { ...failure, ...code };
    const after = pass("after", 11, 12, code);
    expect(compareFailures([first, after]).get(failure.id)?.later).toBe(after);
    for (const patch of [
      { action: "playwright:old" },
      { executionIdentity: { ...identity, sourceRevision: undefined } },
    ])
      expect(
        compareFailures([
          { ...first, ...patch },
          { ...after, ...patch },
        ]).size,
      ).toEqual(0);
  });
});
