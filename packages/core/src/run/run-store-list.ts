import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { PersistedRun } from "./run-store.js";

/** Read one manifest at a time so batch queries need only retain their own
 * members and the requested comparison history, even on a large store. */
export async function* committedRuns(
  root: string,
  load: (directory: string) => Promise<PersistedRun | null>,
): AsyncGenerator<PersistedRun> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  const folders = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  for (const folder of folders.sort().reverse()) {
    const dir = join(root, folder);
    const run = await load(dir).catch(() => null);
    if (run && typeof run === "object") {
      run.dir = dir;
      yield run;
    }
  }
}

export type ReportRunQuery = {
  batchId: string;
  historyLimit: number;
  visible: (run: PersistedRun) => boolean;
};

export async function collectReportRuns(
  records: AsyncIterable<PersistedRun> | Iterable<PersistedRun>,
  query: ReportRunQuery,
): Promise<PersistedRun[]> {
  const results: PersistedRun[] = [];
  let history = 0;
  for await (const run of records) {
    if (!query.visible(run)) continue;
    if (run.batchId !== query.batchId) {
      if (history >= query.historyLimit) continue;
      history++;
    }
    results.push(run);
  }
  return results;
}
