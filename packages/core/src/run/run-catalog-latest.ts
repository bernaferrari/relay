import type { RunSummary } from "@relay/protocol";

/** Input is already scoped and ordered by writtenAt then id, newest first.
 * Group across the full history before projecting or paginating results. */
export function latestRunsByTest<T>(
  newestFirst: Iterable<T>,
  sourceOf: (run: T) => RunSummary["sourceTest"],
  appMapId?: string,
): T[] {
  const seen = new Set<string>();
  const latest: T[] = [];
  for (const run of newestFirst) {
    const source = sourceOf(run);
    if (!source || (appMapId && source.appMapId !== appMapId)) continue;
    const key = JSON.stringify([source.appMapId, source.testId]);
    if (seen.has(key)) continue;
    seen.add(key);
    latest.push(run);
  }
  return latest;
}
