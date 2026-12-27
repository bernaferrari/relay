import {
  isFlaky,
  type ProductRunSummary as Run,
  type ProductTestSummary,
} from "@relay/product/catalog";
import { investigateFailure } from "@relay/product/investigation";
import { runStateOf, type RunState } from "../components/run-status";

export function buildKey(run: Run): string {
  const { sourceRevision, buildId, artifactDigest, appVersion } = run.executionIdentity ?? {};
  if (artifactDigest || appVersion)
    return JSON.stringify([sourceRevision, buildId, artifactDigest, appVersion]);
  return sourceRevision || buildId ? JSON.stringify([sourceRevision, buildId]) : "";
}

function recentFirst(a: Run, b: Run) {
  return (b.startedAt ?? b.queuedAt) - (a.startedAt ?? a.queuedAt) || b.queuedAt - a.queuedAt;
}

export function buildsForRuns(runs: readonly Run[]) {
  const builds = new Map<string, string>();
  for (const run of [...runs].sort(recentFirst)) {
    const { sourceRevision, buildId, artifactDigest, appVersion } = run.executionIdentity ?? {};
    const key = buildKey(run);
    if (key) {
      const version = appVersion ? "Version " + appVersion : undefined;
      builds.set(
        key,
        [buildId, version, sourceRevision, artifactDigest].filter(Boolean).join(" · "),
      );
    }
  }
  return Array.from(builds, ([value, label]) => ({ value, label }));
}

// The project and test hashes are stamped by the importers. A title is
// neither unique nor stable. Do not join older runs by display text.
function codeTest(run: Run) {
  return /^(playwright|e2e):([a-f0-9]{32}):([a-f0-9]{32})$/u.exec(run.action);
}

function project(run: Run) {
  if (run.appMapId) return "app:" + run.appMapId;
  const match = codeTest(run);
  return match ? match[1] + ":" + match[2] : undefined;
}

export function platformTitle(platform?: string) {
  switch (platform) {
    case "web":
    case "browser":
      return "Web";
    case "ios":
      return "iOS";
    case "android":
      return "Android";
    case "macos":
      return "macOS";
    case "windows":
      return "Windows";
    case "desktop":
      return "Desktop";
    default:
      return platform || "Unspecified";
  }
}

function displayName(run: Run) {
  return (
    run.appName || (codeTest(run)?.[1] === "playwright" ? "Playwright" : codeTest(run) ? "E2E" : "")
  );
}

export type FailureComparison = { earlier?: Run; later?: Run };

function setupKey(run: Run) {
  const identity = run.executionIdentity;
  if (!identity?.platform || (!identity.deviceId && !identity.targetProfileId)) return;
  const saved = run.appMapId && run.testId && run.comparisonKey;
  // Imported projects have no immutable authored plan. Only compare the
  // upstream test identity within a known source revision on the same target.
  if (!saved && (!codeTest(run) || !identity.sourceRevision)) return;
  return JSON.stringify([
    saved ? [run.appMapId, run.testId, run.comparisonKey] : run.action,
    buildKey(run),
    identity.appMapRevision,
    identity.platform,
    identity.deviceId,
    identity.targetProfileId,
    identity.accountId,
    identity.dataSetId,
    identity.startupMode,
  ]);
}

function isClearPass(run: Run) {
  return (
    run.phase === "completed" &&
    run.outcome === "passed" &&
    (!run.review || run.review.status === "approved") &&
    !run.captureSummary?.pending &&
    !run.captureSummary?.missing &&
    !run.captureSummary?.needMoreEvidence &&
    !run.captureSummary?.issue
  );
}

/** Index the nearest non-overlapping clean passes on each side. Concurrent
 * jobs (including timestamp ties) cannot explain what happened on a rerun. */
export function compareFailures(runs: readonly Run[]) {
  const events: { run: Run; key: string; at: number; pass: boolean }[] = [];
  const comparisons = new Map<string, FailureComparison>();
  for (const run of runs) {
    const key = setupKey(run);
    if (!key || run.finishedAt === undefined) continue;
    const start = run.startedAt ?? run.queuedAt;
    if (run.finishedAt < start) continue;
    const state = runStateOf(run);
    if (state === "failed" || state === "blocked") {
      events.push({ run, key, at: start, pass: false });
      comparisons.set(run.id, {});
    } else if (isClearPass(run) && run.evidenceComplete && !run.flaky) {
      events.push({ run, key, at: run.finishedAt, pass: true });
    }
  }
  const nearest = new Map<string, Run>();
  for (const direction of ["earlier", "later"] as const) {
    nearest.clear();
    if (direction === "later") {
      for (const event of events)
        event.at = event.pass ? (event.run.startedAt ?? event.run.queuedAt) : event.run.finishedAt!;
    }
    const order = direction === "earlier" ? 1 : -1;
    events.sort((a, b) => order * (a.at - b.at) || Number(a.pass) - Number(b.pass));
    for (const { run, key, pass } of events) {
      if (pass) nearest.set(key, run);
      else {
        const match = nearest.get(key);
        if (match && match.id !== run.id) comparisons.get(run.id)![direction] = match;
      }
    }
  }
  return comparisons;
}

export function groupFailures(runs: readonly Run[], query = "") {
  type Group = {
    title: string;
    action: string;
    runs: Run[];
    key: string;
    reason?: string;
    app: string;
  };
  const groups = new Map<string, Group>();
  for (const run of [...runs].sort(recentFirst)) {
    const status = runStateOf(run);
    if (status !== "failed" && status !== "blocked") continue;
    const { signature, action, label } = investigateFailure({ status, reason: run.failureSummary });
    const scope = project(run);
    const key =
      signature && scope
        ? JSON.stringify([scope, buildKey(run), platformTitle(run.platform), signature])
        : "run:" + run.id;
    const group = groups.get(key) ?? {
      title: label,
      action,
      runs: [],
      key,
      reason: run.failureSummary,
      app: displayName(run),
    };
    group.runs.push(run);
    groups.set(key, group);
  }
  return Array.from(groups.values())
    .filter(
      (group) =>
        !query ||
        group.runs.some((run) =>
          [
            group.title,
            group.reason,
            group.app,
            run.title,
            run.testName,
            run.targetName,
            platformTitle(run.platform),
          ]
            .join(" ")
            .toLocaleLowerCase()
            .includes(query),
        ),
    )
    .sort((a, b) => b.runs.length - a.runs.length);
}

type CoverageState = RunState | "stale" | "flaky";
export type CoverageRow = {
  key: string;
  name: string;
  app: string;
  platform: string;
  target?: string;
  test?: ProductTestSummary;
  run?: Run;
  state: CoverageState;
  history: Run[];
};

function coverageState(row: CoverageRow): CoverageState {
  const run = row.run;
  if (!run) return "not-run";
  const state = runStateOf(run);
  if (state !== "passed") return state;
  if (!isClearPass(run) || run.evidenceComplete === false) return "review";
  if (row.test && row.test.updatedAt > (run.startedAt ?? run.queuedAt)) return "stale";
  return run.flaky || isFlaky(row.history) ? "flaky" : state;
}

/** Each observed platform and explicit execution configuration gets a row.
 * A passing device cannot hide a failure on another configuration. Keep the
 * inventory across builds so a release filter can reveal missing tests. */
export function coverageRows(
  tests: readonly ProductTestSummary[],
  runs: readonly Run[],
  build = "",
  query = "",
) {
  const testKey = (app: string, id: string) => JSON.stringify([app, id]);
  const inventory = new Map(tests.map((test) => [testKey(test.appMapId, test.id), test]));
  const observed = new Set<string>();
  const rows = new Map<string, CoverageRow>();
  for (const run of [...runs].sort(recentFirst)) {
    const identity = run.executionIdentity;
    const saved = run.testId && run.appMapId ? testKey(run.appMapId, run.testId) : undefined;
    const test = saved ? inventory.get(saved) : undefined;
    if (!test && !codeTest(run)) continue;
    if (test && saved) observed.add(saved);
    const platform = platformTitle(run.platform ?? test?.platform);
    const key = JSON.stringify([
      saved ?? run.action,
      platform,
      identity?.targetProfileId,
      identity?.deviceId ?? run.targetName,
      identity?.accountId,
      identity?.dataSetId,
    ]);
    let row = rows.get(key);
    if (!row) {
      row = {
        key,
        name: test?.name ?? run.title,
        app: test?.appName ?? displayName(run),
        platform,
        target: run.targetName,
        test,
        state: "not-run",
        history: [],
      };
      rows.set(key, row);
    }
    if (!build || buildKey(run) === build) {
      row.run ??= run;
      row.history.push(run);
    }
  }
  for (const [key, test] of inventory) {
    if (!observed.has(key))
      rows.set(key, {
        key,
        name: test.name,
        app: test.appName,
        platform: platformTitle(test.platform),
        test,
        state: "not-run",
        history: [],
      });
  }
  const priority: CoverageState[] = [
    "failed",
    "blocked",
    "review",
    "flaky",
    "stale",
    "not-run",
    "cancelled",
    "paused",
    "running",
    "passed",
  ];
  for (const row of rows.values()) row.state = coverageState(row);
  return Array.from(rows.values())
    .filter(
      (row) =>
        !query ||
        [row.name, row.app, row.platform, row.target, row.state]
          .join(" ")
          .toLocaleLowerCase()
          .includes(query),
    )
    .sort(
      (a, b) =>
        priority.indexOf(a.state) - priority.indexOf(b.state) || a.name.localeCompare(b.name),
    );
}
