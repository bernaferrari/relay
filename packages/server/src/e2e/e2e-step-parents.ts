import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";
import type { PersistedRun } from "@relay/core";
import type { FinishedRun } from "@relay/e2e";

type Report = FinishedRun["report"];
type Sequence = Report["run"]["results"][number]["attempts"][number]["steps"];

// Serial-group members reuse indexes. Resolve a parent only inside the
// original member's sequence, before the projection flattens the trace.
export function stepParents(sequences: readonly Sequence[]) {
  const parents = new Map<string, string>();
  for (const sequence of sequences) {
    for (const [i, step] of sequence.entries()) {
      if (
        step.parent === undefined ||
        step.index !== i ||
        step.parent >= i ||
        step.api === "test.step"
      )
        continue;
      const parent = sequence[step.parent];
      if (parent?.api === "test.step" && parent.index === step.parent)
        parents.set(step.id, parent.id);
    }
  }
  return parents;
}

type Source = { dir: string; inputDigest: string };
type CaseParents = { attempt: number; parents: Map<string, string> };
const maxReportBytes = 8 * 1024 * 1024;

async function fromProvenance(source: Source, upstreamRunId: string) {
  const directory = join(source.dir, "provenance");
  if (!(await lstat(directory)).isDirectory()) return;
  const handle = await open(
    join(directory, "upstream-report.json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > maxReportBytes) return;
    const data = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) return;
    const report: Report = JSON.parse(data.toString("utf8", 0, offset));
    if (
      report.schemaVersion !== "report-1" ||
      report.run.id !== upstreamRunId ||
      createHash("sha256").update(JSON.stringify(report)).digest("hex") !== source.inputDigest
    )
      return;
    const cases = new Map<string, CaseParents>();
    for (const result of report.run.results) {
      if (!result.selected || result.serialGroupId) continue;
      const last = result.attempts.at(-1);
      if (!last) continue;
      if (cases.has(result.id)) return;
      cases.set(result.id, { attempt: last.index + 1, parents: stepParents([last.steps]) });
    }
    return cases;
  } finally {
    await handle.close();
  }
}

// Older imports omitted the explicit parent IDs. Consult one retained report
// per detail request, keeping only identity pairs and never exporting its text.
export function legacyActionParents() {
  let loaded:
    | { hash: string; runId: string; cases: Map<string, CaseParents> | undefined }
    | undefined;
  return async (
    run: Pick<PersistedRun, "dir" | "inputDigest" | "attempts">,
    caseId: string,
    metadata: { reportHash?: unknown; upstreamRunId?: unknown; stepParentsSaved?: unknown },
  ) => {
    const { reportHash, upstreamRunId } = metadata;
    if (
      metadata.stepParentsSaved === true ||
      typeof upstreamRunId !== "string" ||
      typeof reportHash !== "string" ||
      reportHash !== run.inputDigest
    )
      return;
    loaded ??= {
      hash: reportHash,
      runId: upstreamRunId,
      cases: await fromProvenance(run, upstreamRunId).catch(() => undefined),
    };
    if (loaded.hash !== reportHash || loaded.runId !== upstreamRunId) return;
    const match = loaded.cases?.get(caseId);
    return match?.attempt === run.attempts ? match.parents : undefined;
  };
}
