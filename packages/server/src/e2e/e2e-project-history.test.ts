import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { e2eOperationOutputSchemas, maxE2EHistoryCases } from "@relay/protocol";
import { createE2EProjectService } from "./e2e-project-service.js";

test("list uses complete scoped history indexes and keeps sparse latest verdicts beyond its budget", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-e2e-history-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const scope = { ownerId: "fixture", projectId: "workspace" };
  async function fixture(id: string, startedAt: number, count: number, ownerId = scope.ownerId) {
    const dir = join(root, "executions", id);
    await mkdir(dir, { recursive: true });
    const caseIndex = Array.from({ length: count }, (_, i) => ({
      caseId: "case-" + i,
      runId: id + "-run-" + i,
      status: i === 0 ? "failed" : "succeeded",
      durationMs: i,
    }));
    await writeFile(
      join(dir, "execution.json"),
      JSON.stringify({
        id,
        projectId: "suite",
        scope: { ...scope, ownerId },
        startedAt,
        status: "complete",
        logs: "",
        runIds: caseIndex.map((c) => c.runId),
        caseIndex,
      }),
    );
  }
  await fixture("unrelated", 4, 2, "another");
  await fixture("current", 3, maxE2EHistoryCases / 2);
  await fixture("previous", 2, maxE2EHistoryCases / 2);
  await fixture("older", 1, maxE2EHistoryCases / 2 + 1);
  const service = createE2EProjectService(root);
  const { executions } = e2eOperationOutputSchemas["e2e.project.list"].parse(
    await service.list(scope),
  );
  assert.deepEqual(
    executions.map((e) => e.id),
    ["current", "previous", "older"],
  );
  assert.deepEqual(
    executions.map((e) => e.caseHistory?.length),
    [maxE2EHistoryCases / 2, maxE2EHistoryCases / 2, undefined],
  );
  assert.deepEqual(
    executions.map((e) => e.latestCases?.length),
    [maxE2EHistoryCases / 2, 0, 1],
  );
  assert.equal(executions[1]?.caseHistory?.[0]?.durationMs, 0);
  assert.equal(executions[1]?.caseHistory?.[0]?.status, "failed");
  assert.equal(executions[1]?.results, undefined);
  assert.equal(executions[2]?.latestCases?.[0]?.caseId, "case-" + maxE2EHistoryCases / 2);
});
