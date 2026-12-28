import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import {
  fingerprint,
  forecast,
  planShards,
  priority,
  runnerVersion,
  type FleetPlan,
} from "./fleet-plan.js";
import { inspect, part, readPlan, reportFleet, timingHistory, verifyPlan } from "./fleet-report.js";
import { writeFleetJUnit } from "./fleet-junit.js";
import { claim, createFleet, workFleet } from "./fleet.js";
import { readMonitor } from "./fleet-monitor.js";

const sample = Array.from({ length: 800 }, (_, i) => ({
  id: "pair" + i,
  kind: "test" as const,
  target: "macOS",
  disposition: "run" as const,
  agent: "default",
  serialId: undefined,
}));
const criteria = { target: "macOS", batch: 20, machines: 5, estimateMs: 60000 };

test("a short selection fails before requesting individual shards", async () => {
  let calls = 0;
  await assert.rejects(
    planShards(
      async () => {
        calls++;
        return sample.slice(0, 799);
      },
      { ...criteria, minimumTests: 800 },
    ),
    /799 tests, below the required minimum of 800/,
  );
  assert.equal(calls, 1);
});

test("800 tests at 60 seconds fit five machines with 20 minutes spare", async () => {
  const plan: FleetPlan = {
    runner: runnerVersion,
    version: 1,
    createdAt: 0,
    deadline: 180 * 60000,
    projectDigest: fingerprint("fixture"),
    artifactDigest: fingerprint("artifact"),
    machines: 5,
    target: "macOS",
    ...(await planShards(
      async (index) => (index ? sample.slice((index - 1) * 20, index * 20) : sample),
      criteria,
    )),
  };
  assert.equal(forecast(plan).secondsPerTestAtCapacity, 67.5);
  assert.equal(forecast(plan).headroomSeconds, 1200);
  assert.equal(forecast({ ...plan, machines: 1 }).fits, false);
  assert.equal(forecast({ ...plan, machines: 1 }).secondsPerTestAtCapacity, 13.5);
  assert.equal(
    forecast({ ...plan, shards: plan.shards.slice(0, 2) }).secondsPerTestAtCapacity,
    540,
  );
  assert.throws(() => verifyPlan({ ...plan, machines: 1 }, fingerprint(plan)), /stale/);
  const weighted = await planShards(
    async (index) => (index ? sample.slice((index - 1) * 20, index * 20) : sample),
    { ...criteria, history: new Map([["pair777", 120000]]) },
  );
  assert.equal(priority({ ...plan, ...weighted })[0].index, 39);
  await assert.rejects(
    planShards(async (index) => (index ? sample.slice(0, 20) : sample), criteria),
    /Overlapping/,
  );
  await assert.rejects(
    planShards(async () => [{ ...sample[0], disposition: "skip" }], criteria),
    /no skips/,
  );
});

async function fixture(count: number) {
  const root = await mkdtemp(join(tmpdir(), "relay-fleet-"));
  const project = join(root, "project");
  const run = join(root, "round");
  const artifact = join(root, "fixture.app");
  await mkdir(join(artifact, "Contents"), { recursive: true });
  const info = join(artifact, "Contents", "Info.plist");
  await writeFile(info, "offline-build");
  await mkdir(join(project, "tests"), { recursive: true });
  await symlink(join(import.meta.dirname, "../node_modules"), join(project, "node_modules"), "dir");
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({ name: "offline", type: "module" }),
  );
  await writeFile(
    join(project, "e2e.config.ts"),
    'export default {targets:[{name:"macOS", platform:"macos"}]}',
  );
  await writeFile(
    join(project, "tests", "offline.e2e.ts"),
    `import { test,expect } from "e2e";
    for(let i=0;i<${count};i++)test("offline "+i,async()=>{
      expect(process.env.RELAY_FLEET_ARTIFACT?.endsWith(".app")).toBe(true);
      expect(i).toBeGreaterThanOrEqual(0)
    })`,
  );
  const cli = async (command: string, slot = 1, ...args: string[]) => {
    const home = join(root, "home-" + slot);
    await mkdir(home, { recursive: true });
    const base = [
      "--run",
      run,
      "--project",
      project,
      "--target",
      "macOS",
      "--trust-project",
      "--artifact",
      artifact,
    ];
    const { stdout } = await promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        join(import.meta.dirname, "../scripts/fleet.ts"),
        command,
        ...base,
        ...args,
      ],
      { env: { ...process.env, HOME: home }, timeout: 60000 },
    );
    return JSON.parse(stdout);
  };
  return { root, run, cli, info, project };
}

test("a floor and an absolute deadline gate publication of a runnable plan", async (t) => {
  const { root, project, run, cli } = await fixture(2);
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    target: "macOS",
    trust: "trusted-project" as const,
    project,
    artifact: join(root, "fixture.app"),
    machines: 1,
    minutes: 180,
    batch: 20,
    estimateSeconds: 60,
    run,
    minimumTests: 2,
  };
  await assert.rejects(
    createFleet({ ...options, deadline: Date.now() - 1, project: join(root, "absent") }),
    /window has expired/,
  );
  await assert.rejects(cli("plan", 1, "--minimum-tests", "3"), /below the required minimum/);
  await assert.rejects(readPlan(run), { code: "ENOENT" });
  const deadline = Date.now() + 60000;
  const published = await createFleet({ ...options, deadline });
  assert.equal(published.tests, 2);
  assert.equal((await readPlan(run)).deadline, deadline);
  const mismatch = fingerprint("a different coordinator decision");
  const html = join(root, "drift.html");
  const xml = join(root, "drift.xml");
  await assert.rejects(reportFleet(run, html, mismatch), /no longer matches/);
  await assert.rejects(writeFleetJUnit(run, xml, mismatch), /no longer matches/);
  for (const path of [html, xml, join(run, "summary.json")])
    await assert.rejects(readFile(path), { code: "ENOENT" });
  await assert.rejects(
    workFleet({
      ...options,
      slot: 1,
      signal: new AbortController().signal,
      verifyDispatch: async (digest) => {
        assert.equal(digest, published.digest);
        throw Error("Dispatch was withdrawn");
      },
    }),
    /Dispatch was withdrawn/,
  );
  await assert.rejects(readFile(join(part(run, 1), "owner.json")), { code: "ENOENT" });
});

test("a build update during discovery blocks publication and desktop actions", async (t) => {
  const { root, project, run, cli, info } = await fixture(1);
  t.after(() => rm(root, { recursive: true, force: true }));
  const trigger = join(root, "updating");
  const action = join(root, "action");
  await writeFile(
    join(project, "e2e.config.ts"),
    `
    import {existsSync, writeFileSync} from "node:fs";
    if (existsSync(${JSON.stringify(trigger)})) writeFileSync(${JSON.stringify(info)}, "updated");
    export default {targets:[{name:"macOS", platform:"macos"}]};
  `,
  );
  await writeFile(
    join(project, "tests/offline.e2e.ts"),
    `
    import {test} from "e2e";
    import {writeFileSync} from "node:fs";
    test("action", async()=>{writeFileSync(${JSON.stringify(action)}, "ran")});
  `,
  );
  await writeFile(trigger, "");
  await assert.rejects(cli("plan"), /build changed during planning/);
  await assert.rejects(readPlan(run), { code: "ENOENT" });
  await rm(trigger);
  await writeFile(info, "offline-build");
  await cli("plan");
  await writeFile(trigger, "");
  await assert.rejects(cli("work"), /build changed since discovery/);
  await assert.rejects(readFile(action), { code: "ENOENT" });
  assert.equal((await reportFleet(run)).status, "incomplete");
});

test("the offline rehearsal uses the saved workload and keeps synthetic timings separate", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-saved-suite-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const suite = join(root, "suite.json"),
    out = join(root, "proof"),
    run = join(out, "run");
  await writeFile(
    suite,
    JSON.stringify({
      version: 1,
      minimumTests: 4,
      periodMinutes: 120,
      batch: 2,
      estimateSeconds: 47,
    }),
  );
  const rehearse = (n: number) =>
    promisify(execFile)(
      process.execPath,
      [
        "--import",
        "tsx",
        join(import.meta.dirname, "../scripts/rehearse.ts"),
        "--out",
        out,
        "--suite",
        suite,
        "--tests",
        String(n),
        "--machines",
        "1",
      ],
      { timeout: 60000 },
    );
  await assert.rejects(rehearse(3), /below the suite minimum/);
  await rehearse(4);
  const plan = await readPlan(run);
  assert.equal(plan.deadline - plan.createdAt, 120 * 60000);
  assert.deepEqual(
    plan.shards.map((s) => s.estimateMs),
    [94000, 94000],
  );
  const monitor = await readMonitor({ run });
  assert.equal(monitor?.state, "passed");
  assert.equal(monitor?.rehearsal, true);
  assert.equal(monitor?.sample, null);
  await assert.rejects(timingHistory(run, "macOS"), /same target/);
  assert.match(await readFile(join(out, "results.html"), "utf8"), /Offline rehearsal/);
  assert.match(await readFile(join(out, "junit.xml"), "utf8"), /name="relay.offline"/);
});

test("upstream E2E CLI runs on isolated worker homes and checks every result", async () => {
  const scale = process.env.RELAY_FLEET_SCALE_TEST === "1";
  const count = scale ? 800 : 6;
  const machines = scale ? 5 : 2;
  const { root, run, cli, info, project } = await fixture(count);
  try {
    const plan = await cli(
      "plan",
      1,
      "--machines",
      String(machines),
      "--batch",
      scale ? "80" : "2",
    );
    assert.equal(plan.tests, count);
    assert.equal((await reportFleet(run)).status, "incomplete");
    await writeFile(info, "different");
    await assert.rejects(cli("work"), /inputs differ/);
    await writeFile(info, "offline-build");
    const helper = join(project, "helper.ts");
    await writeFile(helper, "export const changed=true");
    await assert.rejects(cli("work"), /inputs differ/);
    await rm(helper);
    const results = await Promise.all(
      Array.from({ length: machines }, (_, i) => cli("work", i + 1, "--slot", String(i + 1))),
    );
    assert.equal(
      results.reduce((n, r) => n + r.completed, 0),
      plan.shards,
    );
    assert.equal((await reportFleet(run)).status, "passed");
    const times = await timingHistory(run);
    assert.equal(times.size, count);
    assert.equal((await cli("work")).completed, 0);
    const path = part(run, 1);
    const bytes = await readFile(join(path, "report.json"));
    const receipt = JSON.parse(await readFile(join(path, "result.json"), "utf8"));
    const frozen = await readPlan(run);
    const late = inspect(
      frozen,
      frozen.shards[0],
      { ...receipt, finishedAt: frozen.deadline + 1 },
      bytes,
    );
    assert.equal(late.status, "failed");
    await writeFile(join(path, "report.json"), "{}");
    assert.equal((await reportFleet(run)).status, "incomplete");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("abandoned claims stay blocked on restart, even with competing workers", async () => {
  const { root, run, cli } = await fixture(2);
  try {
    await cli("plan");
    const path = part(run, 1);
    assert.equal(
      (await Promise.all(Array.from({ length: 12 }, () => claim(path)))).filter(Boolean).length,
      1,
    );
    await writeFile(join(path, "owner.json"), "{}");
    assert.equal((await cli("work")).completed, 0);
    const html = join(root, "missing.html");
    const summary = await reportFleet(run, html);
    assert.match(await readFile(html, "utf8"), /Claimed, no final report/);
    assert.equal(summary.status, "incomplete");
    assert.equal(summary.counts.unfinished, 1);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("a failing shard returns its exact test and report, and is never repeated", async () => {
  const { root, run, cli, project } = await fixture(2);
  try {
    await writeFile(
      join(project, "tests", "offline.e2e.ts"),
      `import {test} from "e2e";
      test("escaped </script><script>alert(1)</script>",async()=>{});
      test("unexpected result",async()=>{await test.step("private-label",async()=>{throw Error("private-payload")})});`,
    );
    await cli("plan");
    await assert.rejects(cli("work"), { code: 1 });
    const html = join(root, "offline.html");
    assert.equal((await reportFleet(run, html)).status, "failed");
    const page = await readFile(html, "utf8");
    assert.match(page, /First failure/);
    assert.match(page, /offline.e2e.ts:/);
    assert.match(page, /&#60;script&#62;/);
    assert.doesNotMatch(page, /private-label|private-payload|<script>alert|src="https?:/);
    assert.match(page, /script-src 'sha256-/);
    await assert.rejects(reportFleet(run, html), { code: "EEXIST" });
    assert.equal(await readFile(html, "utf8"), page);
    const summary = JSON.parse(await readFile(join(run, "summary.json"), "utf8"));
    assert.equal(summary.failures.length, 1);
    assert.equal(summary.failures[0].report, "shard-1/report.json");
    assert.equal(summary.failures[0].title, "unexpected result");
    assert.equal(summary.slowest.length, 2);
    assert.equal((await cli("work")).completed, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("scheduled hosts share one cycle and a repeat invocation cannot resend", async () => {
  const { root, project } = await fixture(6);
  try {
    const pool = join(root, "pool");
    await mkdir(pool);
    const offset = Math.floor(Date.now() / 60000) % 180;
    const run = async (slot: number, elect = false) => {
      const home = join(root, "cycle-" + slot);
      await mkdir(home, { recursive: true });
      return promisify(execFile)(
        process.execPath,
        [
          "--import",
          "tsx",
          join(import.meta.dirname, "../scripts/cycle.ts"),
          "--project",
          project,
          "--artifact",
          join(root, "fixture.app"),
          "--pool",
          elect ? join(root, "elected") : pool,
          "--slot",
          String(slot),
          "--machines",
          elect ? "3" : "2",
          ...(elect ? ["--elect"] : []),
          "--batch",
          "2",
          "--offset",
          String(offset),
          "--trust-project",
        ],
        { env: { ...process.env, HOME: home }, timeout: 60000 },
      );
    };
    const [leader] = await Promise.all([run(1), run(2)]);
    const summary = JSON.parse(leader.stdout.trim().split("\n").at(-1)!);
    assert.equal(summary.status, "passed");
    assert.equal(summary.completedCases, 6);
    const { run: dir } = JSON.parse(leader.stdout.split("\n")[0]!);
    const report = await readFile(join(dir, "index.html"), "utf8");
    assert.match(await readFile(join(dir, "junit.xml"), "utf8"), /tests="6"/);
    assert.match(report, /offline 5/);
    await assert.rejects(run(1), { code: 3 });
    await assert.rejects(run(2), { code: 3 });
    assert.equal(await readFile(join(dir, "index.html"), "utf8"), report);
    // No slot 1. Two contenders race for slot 2 and one for slot 3.
    await mkdir(join(root, "elected"));
    const results = await Promise.allSettled([run(2, true), run(2, true), run(3, true)]);
    assert.equal(results.filter((r) => r.status === "rejected").length, 1);
    const stdout = results.flatMap((r) =>
      r.status === "fulfilled"
        ? r.value.stdout
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [],
    );
    const elected = stdout.filter((x) => x.coordinator);
    assert.equal(elected.length, 1);
    assert.ok([2, 3].includes(elected[0].coordinator));
    assert.equal(stdout.filter((x) => x.status === "passed" && x.completedCases === 6).length, 1);
    assert.equal(
      stdout.reduce((n, x) => n + (x.completed ?? 0), 0),
      3,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("scheduled plans freeze learned costs, configured reserve and fallback costs without changing selection", async (t) => {
  const { root, project, run } = await fixture(2);
  t.after(() => rm(root, { recursive: true, force: true }));
  const base = {
    target: "macOS",
    trust: "trusted-project" as const,
    project,
    artifact: join(root, "fixture.app"),
    machines: 1,
    minutes: 180,
    batch: 1,
    estimateSeconds: 60,
    run,
  };
  await createFleet(base);
  const cold = await readPlan(run);
  const known = cold.shards[1]!.ids[0]!;
  const directory = join(root, "warm");
  const info = await createFleet({
    ...base,
    run: directory,
    scheduleTiming: {
      reserveMs: 600000,
      overheadMs: 20000,
      load: async (digest) => {
        assert.equal(digest, cold.projectDigest);
        return { byHash: new Map([[fingerprint(known), 105000]]), overheadMs: 5000 };
      },
    },
  });
  const warm = await readPlan(directory);
  assert.deepEqual(warm.timing, { reserveMs: 600000, learnedTests: 1 });
  assert.equal(warm.inventoryDigest, cold.inventoryDigest);
  assert.deepEqual(
    warm.shards.map((s) => s.ids),
    cold.shards.map((s) => s.ids),
  );
  assert.deepEqual(
    warm.shards.map((s) => s.estimateMs),
    [80000, 125000],
  );
  assert.equal(info.headroomSeconds, 10800 - 600 - 80 - 125);
  assert.equal(priority(warm)[0]!.index, 2);
  const bad = { ...warm, timing: { reserveMs: 600000, learnedTests: 3 } };
  assert.throws(() => verifyPlan(bad, fingerprint(bad)), /scheduling estimates/);
});
