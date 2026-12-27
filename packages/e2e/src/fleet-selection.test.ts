import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { fingerprint, identifySelection, planShards } from "./fleet-plan.js";
import { compareSelection, selectionDigest, verifiedSelection } from "./fleet-selection.js";
import { readPlan } from "./fleet-report.js";

test("coverage locks bind all identities to the target, independent of ordering and assignment", async () => {
  const ids = ["A", "B", fingerprint("A")];
  const reviewed = identifySelection("macOS", ids);
  const hashes = ids.map((id) => fingerprint(id)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  assert.deepEqual(reviewed.caseHashes, hashes);
  assert.equal(reviewed.selectionDigest, fingerprint([1, "macOS", hashes]));
  assert.equal(
    selectionDigest({
      target: "macOS",
      shards: [
        { index: 1, estimateMs: 2, ids: [ids[2]] },
        { index: 2, estimateMs: 1, ids: ["B", "A"] },
      ],
    }),
    reviewed.selectionDigest,
  );
  assert.notEqual(identifySelection("another", ids).selectionDigest, reviewed.selectionDigest);
  for (const other of [
    ["A", "B"],
    ["A", "B", "C"],
    [...ids, "extra"],
  ]) {
    let calls = 0;
    await assert.rejects(
      planShards(
        async () => {
          calls++;
          return other.map((id) => ({
            id,
            kind: "test" as const,
            target: "macOS",
            disposition: "run" as const,
            agent: "default",
            serialId: undefined,
          }));
        },
        {
          target: "macOS",
          batch: 2,
          machines: 2,
          estimateMs: 1,
          selectionDigest: reviewed.selectionDigest,
        },
      ),
      /reviewed selection/,
    );
    assert.equal(calls, 1);
  }
});

test("selection export re-verifies all evidence and rejects a same-size replacement before dispatch", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-selection-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project"),
    artifact = join(root, "Example.app");
  await mkdir(join(artifact, "Contents"), { recursive: true });
  await writeFile(join(artifact, "Contents/Info.plist"), "offline");
  await mkdir(join(project, "tests"), { recursive: true });
  await symlink(join(import.meta.dirname, "../node_modules"), join(project, "node_modules"), "dir");
  await writeFile(join(project, "package.json"), '{"type":"module"}');
  await writeFile(
    join(project, "e2e.config.ts"),
    'export default {targets:[{name:"macOS",platform:"macos"}]}',
  );
  const cases = async (title: string) =>
    writeFile(
      join(project, "tests/private-file.e2e.ts"),
      `
    import {test} from "e2e";
    test("private-stable",async()=>{});
    test(${JSON.stringify(title)},async()=>{});
  `,
    );
  const cli = async (command: string, run: string, ...args: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        join(import.meta.dirname, "../scripts/fleet.ts"),
        command,
        "--run",
        run,
        ...args,
      ],
      { env: { ...process.env, HOME: root }, timeout: 60000 },
    );
    return JSON.parse(stdout);
  };
  const reviewed = join(root, "reviewed"),
    candidate = join(root, "candidate");
  const baseline = join(root, "baseline.json"),
    suite = join(root, "suite.json");
  const common = ["--project", project, "--artifact", artifact, "--trust-project"];
  await cases("private-critical");
  await cli("plan", reviewed, ...common, "--target", "macOS");
  await writeFile(join(reviewed, "summary.json"), '{"status":"passed"}');
  await assert.rejects(cli("selection", reviewed, "--out", baseline), /verified passing/);
  await cli("work", reviewed, ...common, "--target", "macOS");
  const result = await cli("selection", reviewed, "--out", baseline);
  const bytes = await readFile(baseline, "utf8");
  const lock = JSON.parse(bytes);
  assert.equal((await stat(baseline)).mode & 0o077, 0);
  assert.doesNotMatch(bytes + JSON.stringify(result), /private|\.e2e\.ts|Example\.app/);
  assert.equal(result.tests, 2);
  assert.equal(result.selectionDigest, selectionDigest(await readPlan(reviewed)));
  assert.equal(result.selectionDigest, lock.selectionDigest);
  await assert.rejects(verifiedSelection(reviewed, baseline), { code: "EEXIST" });
  await writeFile(
    suite,
    JSON.stringify({ version: 1, minimumTests: 2, selectionDigest: lock.selectionDigest }),
  );
  await cli("plan", candidate, ...common, "--portable", "--machines", "2", "--suite", suite);
  assert.equal((await cli("selection", candidate, "--compare", baseline)).status, "matches");
  await assert.rejects(verifiedSelection(candidate), /verified passing/);
  await assert.rejects(
    cli("selection", candidate, "--out", baseline, "--compare", baseline),
    /either/,
  );
  const wrong = join(root, "wrong.json");
  await writeFile(
    wrong,
    JSON.stringify({ ...lock, caseHashes: [lock.caseHashes[0], lock.caseHashes[0]] }),
  );
  await assert.rejects(compareSelection(candidate, wrong), /inconsistent/);
  await writeFile(wrong, JSON.stringify({ ...lock, selectionDigest: fingerprint("unrelated") }));
  await assert.rejects(compareSelection(candidate, wrong), /inconsistent/);
  await writeFile(wrong, '{"private text"');
  await assert.rejects(compareSelection(candidate, wrong), {
    message: "Expected a JSON selection baseline.",
  });
  await cases("private-replacement");
  const drift = join(root, "drift");
  await assert.rejects(cli("plan", drift, ...common, "--suite", suite), /reviewed selection/);
  await assert.rejects(
    cli(
      "plan",
      drift,
      ...common,
      "--portable",
      "--target",
      "macOS",
      "--selection-digest",
      lock.selectionDigest,
    ),
    /reviewed selection/,
  );
  await assert.rejects(readPlan(drift), { code: "ENOENT" });
  await cli("plan", drift, ...common, "--target", "macOS");
  await assert.rejects(
    cli("selection", drift, "--compare", baseline),
    (error: Error & { code: number; stdout: string }) => {
      assert.equal(error.code, 1);
      const diff = JSON.parse(error.stdout);
      assert.equal(diff.status, "changed");
      assert.equal(diff.removed.length, 1);
      assert.equal(diff.added.length, 1);
      assert.equal(diff.tests, diff.expectedTests);
      assert.doesNotMatch(error.stdout, /private/);
      return true;
    },
  );
  await writeFile(join(reviewed, "shard-1/report.json"), "{}");
  await assert.rejects(verifiedSelection(reviewed), /verified passing/);
});
