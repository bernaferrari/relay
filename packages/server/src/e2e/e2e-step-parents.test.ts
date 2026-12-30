import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { legacyActionParents, stepParents } from "./e2e-step-parents.js";

test("only explicit test.step parents in the same member may own child actions", () => {
  const member = (key: string) => [
    { id: key, index: 0, api: "test.step" },
    { id: key + "-tap", index: 1, parent: 0, api: "locator.tap" },
    { id: key + "-inner", index: 2, parent: 1, api: "locator.tap" },
    { id: key + "-outside", index: 3, api: "locator.tap" },
    { id: key + "-future", index: 4, parent: 5, api: "locator.tap" },
    { id: key + "-later", index: 5, api: "test.step" },
  ];
  const sequences = [member("a"), member("b")] as unknown as Parameters<typeof stepParents>[0];
  assert.deepEqual(
    [...stepParents(sequences)],
    [
      ["a-tap", "a"],
      ["b-tap", "b"],
    ],
  );
});

test("legacy runs recover identity pairs from one matching immutable report, never changed or external data", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-legacy-parents-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const provenance = join(dir, "provenance");
  await mkdir(provenance);
  const file = join(provenance, "upstream-report.json");
  const result = (id: string) => ({
    id,
    selected: true,
    attempts: [
      { index: 0, steps: [] },
      {
        index: 1,
        steps: [
          { index: 0, id: "open", api: "test.step", label: "private value" },
          { index: 1, id: "click", parent: 0, api: "locator.click", label: "other private value" },
        ],
      },
    ],
  });
  const report = {
    schemaVersion: "report-1",
    run: { id: "execution", results: [result("one"), result("two")] },
  };
  const inputDigest = createHash("sha256").update(JSON.stringify(report)).digest("hex");
  const run = { dir, inputDigest, attempts: 2 };
  const metadata = { reportHash: inputDigest, upstreamRunId: "execution" };
  const read = legacyActionParents();
  await writeFile(file, JSON.stringify(report, null, 2));
  assert.deepEqual(await read(run, "one", metadata), new Map([["click", "open"]]));
  assert.equal(await read(run, "unknown", metadata), undefined);
  assert.equal(await read({ ...run, attempts: 1 }, "one", metadata), undefined);
  assert.equal(await read(run, "one", { ...metadata, upstreamRunId: "other" }), undefined);
  assert.equal(await read(run, "one", { ...metadata, stepParentsSaved: true }), undefined);
  await writeFile(file, JSON.stringify({ ...report, changed: true }));
  assert.deepEqual(await read(run, "two", metadata), new Map([["click", "open"]]));
  assert.equal(await legacyActionParents()(run, "one", metadata), undefined);
  await rm(file);
  await writeFile(join(dir, "external"), JSON.stringify(report));
  await symlink(join(dir, "external"), file);
  assert.equal(await legacyActionParents()(run, "one", metadata), undefined);
});
