import { contextDifferences, type MapRun, type ResultSummary } from "../history";
import { type FlowCase, type FlowStatus } from "../model";

export type Outcome = ResultSummary & { run: MapRun };

export const filters = {
  all: "All tests",
  failed: "Failures",
  mixed: "Mixed outcomes",
  flaky: "Passed on retry",
  incomplete: "Unfinished",
  slow: "Slower passes",
  none: "No result",
};
export type Filter = keyof typeof filters;
export type Order = "attention" | "slow" | "name" | "rate";

export function unfinished(status: FlowStatus) {
  return status === "incomplete" || status === "blocked" || status === "cancelled";
}

function counts(results: ResultSummary[]) {
  const totals = { passed: 0, failed: 0, flaky: 0, unfinished: 0, skipped: 0, running: 0 };
  for (const { status } of results) {
    if (status === "planned") continue;
    if (status === "incomplete" || status === "blocked" || status === "cancelled")
      totals.unfinished++;
    else totals[status]++;
  }
  const decided = totals.passed + totals.failed + totals.flaky;
  return { ...totals, decided, rate: decided ? totals.passed / decided : undefined };
}

function measured(ms?: number): ms is number {
  return ms !== undefined && Number.isFinite(ms) && ms >= 0;
}

function median(values: number[]) {
  if (!values.length) return;
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  const upper = values[middle];
  if (upper === undefined || values.length % 2) return upper;
  const lower = values[middle - 1];
  return lower === undefined ? undefined : (lower + upper) / 2;
}

// Compare successful runs of the same case only. A fast failure should never
// become a baseline. The latest passing result may have no timing at all.
function performance(results: Outcome[], id: string) {
  const pass = results.find((r) => r.status === "passed");
  const prior: number[] = [];
  let maximum = 0;
  for (const result of results) {
    if (result.status !== "passed" || !measured(result.durationMs)) continue;
    if (pass && contextDifferences(pass.run, result.run, id).length) continue;
    maximum = Math.max(maximum, result.durationMs);
    if (pass && result.run.startedAt < pass.run.startedAt) prior.push(result.durationMs);
  }
  const ms = measured(pass?.durationMs) ? pass.durationMs : undefined;
  const baseline = median(prior);
  const delta = ms === undefined || baseline === undefined ? undefined : ms - baseline;
  const slow =
    prior.length >= 2 && delta !== undefined && delta >= 500 && delta >= (baseline ?? 0) * 0.2;
  return { pass, ms, baseline, delta, samples: prior.length, slow, maximum };
}

export function summarizeQuality(cases: FlowCase[], runs: MapRun[]) {
  const outcomes = new Map(cases.map((item) => [item.id, [] as Outcome[]]));
  const all: Outcome[] = [];
  const columns = runs.map((run) => {
    const recorded: Outcome[] = [];
    for (const [id, result] of run.results) {
      const list = outcomes.get(id);
      if (!list || result.status === "planned") continue;
      // Offline results can include the entire case. Keep just the summary.
      const { status, durationMs, build, platform, initialState, finding } = result;
      const outcome = { run, status, durationMs, build, platform, initialState, finding };
      recorded.push(outcome);
      list.push(outcome);
      all.push(outcome);
    }
    return { run, ...counts(recorded), total: recorded.length };
  });
  const rows = cases.map((item) => {
    const results = outcomes.get(item.id)!;
    const timing = performance(results, item.id);
    const fail = results.find((r) => r.status === "failed");
    const pass = timing.pass;
    const mixed = fail && pass ? fail : undefined;
    // Mixed outcomes can be caused by changes between builds or by a recovery.
    // Only count an inconsistency when passes and failures share recorded conditions.
    const observed = new Map<string, Set<string>>();
    let inconsistent = false;
    for (const r of results) {
      if (
        !r.build ||
        !r.platform ||
        !r.initialState ||
        !r.run.launchMode ||
        !["failed", "passed"].includes(r.status)
      )
        continue;
      const key = JSON.stringify([r.build, r.platform, r.initialState, r.run.launchMode]);
      const states = observed.get(key) ?? new Set<string>();
      states.add(r.status);
      if (states.size > 1) inconsistent = true;
      observed.set(key, states);
    }
    const links = {
      all: results[0] as Outcome | undefined,
      failed: fail,
      mixed,
      flaky: results.find((r) => r.status === "flaky"),
      incomplete: results.find((r) => unfinished(r.status)),
      slow: timing.slow ? timing.pass : undefined,
      none: undefined,
    };
    return { item, ...counts(results), timing, links, inconsistent, results };
  });
  const sizes = (Object.keys(filters) as Filter[]).map((key) => ({
    key,
    label: filters[key],
    count: rows.filter((row) => matches(row, key)).length,
  }));
  return {
    rows,
    ...counts(all),
    columns,
    sizes,
    mixed: rows.filter((r) => r.links.mixed).length,
    inconsistent: rows.filter((r) => r.inconsistent).length,
  };
}
export type Summary = ReturnType<typeof summarizeQuality>;
export type TestRow = Summary["rows"][number];

function matches(row: { links: Record<Filter, Outcome | undefined> }, filter: Filter) {
  if (filter === "all") return true;
  return filter === "none" ? !row.links.all : !!row.links[filter];
}

function priority(row: TestRow) {
  const latest = row.links.all;
  if (latest?.status === "failed") return 0;
  if (latest?.status === "flaky") return 1;
  if (latest && unfinished(latest.status)) return 2;
  if (row.timing.slow) return 3;
  if (row.failed || row.flaky) return 4;
  if (!latest) return 6;
  return 5;
}

export function selectRows(rows: TestRow[], filter: Filter, order: Order, query: string) {
  const text = query.trim().toLowerCase();
  return rows
    .filter(
      (row) =>
        matches(row, filter) &&
        (!text ||
          [row.item.title, row.item.group, row.item.target].some((part) =>
            part.toLowerCase().includes(text),
          )),
    )
    .sort((a, b) => {
      if (order === "slow") return (b.timing.ms ?? -1) - (a.timing.ms ?? -1);
      if (order === "name") return a.item.title.localeCompare(b.item.title);
      if (order === "rate") return (a.rate ?? 2) - (b.rate ?? 2);
      return priority(a) - priority(b) || b.failed - a.failed;
    });
}

export function percent(rate?: number) {
  if (rate === undefined) return "—";
  const rounded = Math.round(rate * 1000) / 10;
  if (rounded === 100 && rate < 1) return ">99.9%";
  if (!rounded && rate > 0) return "<0.1%";
  return rounded + "%";
}
