import { canonicalSha256 } from "./canonical-json.js";

export function desktopCaseHash(id: string) {
  return canonicalSha256(id).slice("sha256:".length);
}

/** Stable across collection order, shard count, worktrees and application builds. */
export function desktopSelectionDigest(target: string, hashedCases: readonly string[]) {
  return canonicalSha256([1, target, [...hashedCases].sort()]).slice("sha256:".length);
}

// A suite describes the workload. Paths and trust stay on the host.
export const defaults = {
  version: 1,
  target: "macOS",
  periodMinutes: 180,
  offsetMinutes: 0,
  batch: 20,
  minimumTests: 1,
  estimateSeconds: 60,
  overheadSeconds: 20,
  reserveMinutes: 10,
};

export type Suite = typeof defaults & { selectionDigest?: string };
export function parseSuite(source: string): Suite {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch {
    throw Error("Expected a JSON suite.");
  }
  return validateSuite(value);
}

export function validateSuite(value: unknown): Suite {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    !("version" in value) ||
    value.version !== 1 ||
    Object.keys(value).some((key) => key !== "selectionDigest" && !Object.hasOwn(defaults, key))
  )
    throw Error(
      "Use a version 1 suite with workload settings only. Keep host paths and trust separate.",
    );
  const suite = { ...defaults, ...value, version: value.version };
  if (!Object.hasOwn(value, "reserveMinutes"))
    suite.reserveMinutes = Math.min(suite.reserveMinutes, Math.floor(suite.periodMinutes / 4));
  return checkedWorkload(suite);
}

// Also embedded in the offline capacity planner. Keep this function standalone.
export function checkedWorkload(suite: Suite) {
  if (
    Object.hasOwn(suite, "selectionDigest") &&
    (typeof suite.selectionDigest !== "string" || !/^[0-9a-f]{64}$/.test(suite.selectionDigest))
  )
    throw Error("Use a 64-character lowercase selection digest from a reviewed test set.");
  if (typeof suite.target !== "string" || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(suite.target))
    throw Error("Select a single E2E target by name.");
  for (const [key, min, max] of [
    ["periodMinutes", 5, 1440],
    ["offsetMinutes", 0, suite.periodMinutes - 1],
    ["batch", 1, 10000],
    ["minimumTests", 1, 10000],
    ["estimateSeconds", 1, 86400],
    ["overheadSeconds", 0, 86400],
    ["reserveMinutes", 0, suite.periodMinutes - 1],
  ] as const) {
    const number = suite[key];
    if (!Number.isSafeInteger(number) || number < min || number > max)
      throw Error(`Use a whole number from ${min} to ${max} for ${key}.`);
  }
  return suite;
}

/** Standalone so the exact same forecast can run in an offline snapshot.
 * Shard sizes assume independent, uniformly timed tests. Use plan for serial groups. */
export function capacity(
  tests: number,
  seconds: number,
  machines: number,
  minutes: number,
  batch: number,
  overhead: number,
  reserve: number,
  unavailable = 0,
) {
  if (
    ![tests, seconds, machines, minutes, batch, overhead, reserve, unavailable].every(
      Number.isFinite,
    ) ||
    ![tests, machines, minutes, batch, reserve, unavailable].every(Number.isInteger) ||
    tests < 1 ||
    tests > 10000 ||
    seconds <= 0 ||
    seconds > 86400 ||
    machines < 0 ||
    machines > 128 ||
    minutes < 1 ||
    minutes > 1440 ||
    batch < 1 ||
    batch > 10000 ||
    overhead < 0 ||
    overhead > 86400 ||
    reserve < 0 ||
    reserve >= minutes ||
    unavailable < 0
  )
    return null;
  // An absent Mac changes the number of workers, never the frozen partition count.
  const shards = Math.min(
    128,
    tests,
    Math.max(1, machines) * Math.ceil(tests / batch / Math.max(1, machines)),
  );
  const slots = machines - unavailable;
  if (slots < 1) return { shards, slots: 0, needed: null, spare: null, fits: false };
  const loads = Array<number>(slots).fill(0);
  for (let i = 0; i < shards; i++) {
    const least = Math.min(...loads);
    const target = loads.indexOf(least);
    const count = Math.floor(tests / shards) + (i < tests % shards ? 1 : 0);
    loads[target] = least + count * seconds + overhead;
  }
  const needed = Math.ceil(Math.max(...loads)) + reserve * 60;
  return { shards, slots, needed, spare: minutes * 60 - needed, fits: needed <= minutes * 60 };
}

/** Losing one worker after partitioning can add an extra wave of shards.
 * Search with each candidate's own partition count, even when it means
 * provisioning more than the minimum plus one. Shared pools only. */
export function minimumWorkers(
  model: (workers: number, unavailable: number) => ReturnType<typeof capacity>,
  unavailable = 0,
) {
  for (let n = unavailable + 1; n <= 128; n++) if (model(n, unavailable)?.fits) return n;
  return null;
}

// Check the UTC clock even when launchd delays a tick after sleep or a local time change.
export function utcStart(suite: Pick<Suite, "periodMinutes" | "offsetMinutes">, now: number) {
  const period = suite.periodMinutes * 60000,
    offset = suite.offsetMinutes * 60000;
  return Math.floor((now - offset) / period) * period + offset;
}

export function preview(suite: Suite, tests: number, machines: number, now = Date.now()) {
  const { estimateSeconds, periodMinutes, batch, overheadSeconds, reserveMinutes } = suite;
  const plan = (workers: number, unavailable = 0) =>
    capacity(
      tests,
      estimateSeconds,
      workers,
      periodMinutes,
      batch,
      overheadSeconds,
      reserveMinutes,
      unavailable,
    );
  const estimate = plan(machines);
  if (!estimate) throw Error("Check test count and machines.");

  // Intervals like five hours cross UTC midnight without resetting.
  const midnight = Math.floor(now / 86_400_000) * 86_400_000;
  const period = periodMinutes * 60_000;
  const first = utcStart(suite, midnight - 1) + period;
  const startsUtc: string[] = [];
  for (let start = first; start < midnight + 86_400_000; start += period)
    startsUtc.push(new Date(start).toISOString().slice(11, 16));
  return {
    mode: "estimate",
    suite,
    tests,
    machines,
    startsUtc,
    scheduleDateUtc: new Date(midnight).toISOString().slice(0, 10),
    repeatsDaily: 1440 % periodMinutes === 0,
    estimateSeconds: estimate.needed,
    spareSeconds: estimate.spare,
    fits: estimate.fits,
    meetsMinimum: tests >= suite.minimumTests,
    shards: estimate.shards,
    withOneUnavailableSeconds: machines > 0 ? plan(machines, 1)?.needed : null,
    minimumMachines: minimumWorkers(plan),
    minimumWithOneUnavailable: minimumWorkers(plan, 1),
    assumptions:
      "Independent tests of equal length, one active session per worker. Setup and reserve only affect this estimate.",
  };
}
