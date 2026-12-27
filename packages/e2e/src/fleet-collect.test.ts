import { test } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  symlink,
  writeFile,
  copyFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { distribute, fingerprint } from "./fleet-plan.js";
import { readPlan, verifyPlan } from "./fleet-report.js";
import { readMonitor } from "./fleet-monitor.js";
import { collectFleet } from "./fleet-collect.js";

test("portable placements assign the longest work first and keep each shard intact", () => {
  const shards = [3, 8, 5, 4].map((estimateMs, i) => ({
    index: i + 1,
    ids: ["case" + i],
    estimateMs,
  }));
  assert.deepEqual(distribute({ machines: 2, shards }).assignment, [1, 1, 2, 2]);
});

test("independent job directories give exactly one complete portable run", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-ci-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "suite"),
    app = join(root, "fixture.app"),
    plan = join(root, "selection");
  await mkdir(join(project, "tests"), { recursive: true });
  await mkdir(join(app, "Contents"), { recursive: true });
  await writeFile(join(app, "Contents", "Info.plist"), "build");
  await symlink(join(import.meta.dirname, "../node_modules"), join(project, "node_modules"), "dir");
  await writeFile(join(project, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(
    join(project, "e2e.config.ts"),
    'export default {targets:[{name:"macOS",platform:"macos"}],cache:"off"}',
  );
  await writeFile(
    join(project, "tests/fixture.e2e.ts"),
    `import {test,expect} from "e2e";
  for(let i=0;i<4;i++)test("fixture "+i,async()=>{expect(process.env.RELAY_FLEET_ARTIFACT?.endsWith(".app")).toBe(true)});`,
  );
  const suite = join(root, "suite.json");
  await writeFile(suite, '{"version":1,"batch":1}');
  const cli = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(
      process.execPath,
      ["--import", "tsx", join(import.meta.dirname, "../scripts/fleet.ts"), ...args],
      { env: { ...process.env, HOME: root }, timeout: 90000 },
    );
    return JSON.parse(stdout);
  };
  const trusted = ["--project", project, "--artifact", app, "--trust-project"];
  const info = await cli(
    "plan",
    "--portable",
    "--run",
    plan,
    ...trusted,
    "--suite",
    suite,
    "--machines",
    "2",
  );
  assert.deepEqual(info.slots, [1, 2]);
  const frozen = await readPlan(plan);
  assert.ok(frozen.version === 2);
  const corrupt = { ...frozen, assignment: [1, 1, 1, 1] };
  assert.throws(() => verifyPlan(corrupt, fingerprint(corrupt)), /assignment/);
  await assert.rejects(
    cli("work", "--run", plan, ...trusted, "--target", "macOS"),
    /portable work/,
  );
  await assert.rejects(
    cli(
      "work",
      "--run",
      join(root, "no-slot"),
      ...trusted,
      "--target",
      "macOS",
      "--plan",
      plan,
      "--digest",
      info.digest,
    ),
    /Supply --slot/,
  );
  const job1 = join(root, "worker-1"),
    job2 = join(root, "worker-2");
  const run = async (slot: number, output: string, digest = info.digest) => {
    const inbox = join(root, "input-" + slot);
    await mkdir(inbox, { recursive: true });
    await copyFile(join(plan, "plan.json"), join(inbox, "plan.json"));
    return cli(
      "work",
      "--slot",
      String(slot),
      "--run",
      output,
      "--plan",
      inbox,
      "--target",
      "macOS",
      "--digest",
      digest,
      ...trusted,
    );
  };
  await assert.rejects(run(1, job1, "incorrect"), /matching --digest/);
  assert.equal((await run(1, job1)).completed, 2);
  await assert.rejects(run(1, join(root, "retry")), /already claimed/);
  const partial = join(root, "partial");
  await assert.rejects(
    cli(
      "collect",
      "--run",
      partial,
      "--plan",
      plan,
      "--from",
      job1,
      "--junit",
      join(root, "partial.xml"),
    ),
    { code: 3 },
  );
  const data = await readMonitor({ run: partial });
  assert.equal(data?.state, "incomplete");
  assert.equal(data?.slots[1].state, "missing");
  assert.equal(data?.completed, 2);
  assert.match(await readFile(join(root, "partial.xml"), "utf8"), /errors="2"/);
  assert.equal((await run(2, job2)).completed, 2);
  await assert.rejects(
    collectFleet({ plan, run: join(root, "duplicate"), from: [job1, job1] }),
    /Duplicate/,
  );
  const destination = join(root, "combined");
  const result = await cli(
    "collect",
    "--plan",
    plan,
    "--run",
    destination,
    "--from",
    job2,
    "--from",
    job1,
    "--junit",
    join(root, "results.xml"),
  );
  assert.equal(result.status, "passed");
  assert.equal(result.junit.tests, 4);
  await assert.rejects(collectFleet({ plan, run: destination, from: [job1, job2] }), {
    code: "EEXIST",
  });
  await rename(join(job2, "shard-2"), join(job1, "shard-2"));
  await assert.rejects(collectFleet({ plan, run: join(root, "bad"), from: [job1] }), /misassigned/);
  await rename(join(job1, "shard-2"), join(job2, "shard-2"));
  const report = join(job1, "shard-1/report.json");
  await writeFile(report, "{}");
  await assert.rejects(
    collectFleet({ plan, run: join(root, "tampered"), from: [job1] }),
    /invalid evidence/,
  );
  await assert.rejects(readPlan(join(root, "tampered")), { code: "ENOENT" });
  await rename(report, report + ".bak");
  await symlink(report + ".bak", report);
  await assert.rejects(collectFleet({ plan, run: join(root, "link"), from: [job1] }));
  await writeFile(join(job2, "assignment.json"), '{"planDigest":"old","slot":2}');
  await assert.rejects(
    collectFleet({ plan, run: join(root, "stale"), from: [job2] }),
    /different plan/,
  );
});
