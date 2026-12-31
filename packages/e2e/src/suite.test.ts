import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import { promisify } from "node:util";
import {
  agent,
  cycleArgs,
  defaults,
  due,
  parseSuite,
  preview,
  utcStart,
  validTick,
  windowName,
} from "./suite.js";
import { reserveWindow } from "./suite-window.js";

const execute = promisify(execFile);
async function fixture(t: TestContext) {
  const home = await mkdtemp(join(tmpdir(), "suite-host-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  const root = resolve(import.meta.dirname, "..");
  const suite = join(home, "suite.json");
  const project = join(home, "a & b");
  const artifact = join(home, "Demo.app");
  const pool = join(home, "private");
  const plist = join(home, "worker.plist");
  const host = { suite, project, artifact, pool, machines: 1, slot: 1 };
  const flags = ["--suite", suite, "--project", project, "--pool", pool, "--artifact", artifact];
  const env: NodeJS.ProcessEnv = { ...process.env, HOME: home };
  delete env.RELAY_FLEET_MIN_FREE_MIB;
  const options = { env, cwd: root, timeout: 45000 };
  const command = (...args: string[]) =>
    execute(process.execPath, ["--import", "tsx", "scripts/suite.ts", ...args], options);
  return { home, suite, project, artifact, pool, plist, host, flags, command, options, root };
}

test("portable suite validates the workload and previews zero to many workers without project inputs", async (t) => {
  const f = await fixture(t);
  const five = JSON.parse((await f.command("preview", "--machines", "5")).stdout);
  assert.equal(five.spareSeconds, 440);
  assert.equal(five.minimumMachines, 5);
  assert.equal(five.minimumWithOneUnavailable, 7);
  assert.equal(preview(defaults, 800, 6).withOneUnavailableSeconds, 11040);
  assert.equal(preview(defaults, 800, 7).withOneUnavailableSeconds, 8780);
  assert.equal(five.withOneUnavailableSeconds, 12800);
  assert.deepEqual(five.startsUtc, [
    "00:00",
    "03:00",
    "06:00",
    "09:00",
    "12:00",
    "15:00",
    "18:00",
    "21:00",
  ]);
  assert.equal(preview(defaults, 800, 1).fits, false);
  assert.equal(preview(defaults, 800, 0).estimateSeconds, null);
  assert.equal(defaults.minimumTests, 1);
  assert.equal(preview({ ...defaults, minimumTests: 800 }, 799, 5).meetsMinimum, false);
  assert.equal(preview({ ...defaults, minimumTests: 800 }, 800, 5).meetsMinimum, true);
  assert.deepEqual(await readdir(f.home), []);
  assert.deepEqual(parseSuite('{"version":1}'), defaults);
  assert.deepEqual(
    preview(parseSuite('{"version":1,"periodMinutes":1440,"offsetMinutes":100}'), 2, 1).startsUtc,
    ["01:40"],
  );
  for (const field of [
    { version: 2 },
    { periodMinutes: 4 },
    { offsetMinutes: 180 },
    { reserveMinutes: 180 },
    { estimateSeconds: "10" },
    { overheadSeconds: -1 },
    { batch: 0 },
    { selectionDigest: null },
    { selectionDigest: "" },
    { selectionDigest: "A".repeat(64) },
    { selectionDigest: "abc" },
    { minimumTests: 0 },
    { minimumTests: 10001 },
    { target: "-bad" },
    { slot: 1 },
    { trust: true },
    { command: "echo" },
    { artifact: "foo" },
  ]) {
    assert.throws(() => parseSuite(JSON.stringify({ version: 1, ...field })));
  }
  const selectionDigest = "a".repeat(64);
  const locked = parseSuite(JSON.stringify({ version: 1, selectionDigest }));
  const cycle = cycleArgs(locked, f.host);
  assert.equal(cycle[cycle.indexOf("--selection-digest") + 1], selectionDigest);
  assert.notEqual(agent(locked, f.host, f.root).plist, agent(defaults, f.host, f.root).plist);
  assert.throws(() => agent(defaults, f.host, f.root, "1</string>"), /positive integer/);
  const guarded = agent(defaults, f.host, f.root, "8192").plist;
  assert.match(guarded, /<key>RELAY_FLEET_MIN_FREE_MIB<\/key><string>8192<\/string>/);
  assert.throws(() => parseSuite("{"));
  assert.throws(() => parseSuite('{"version":1,"__proto__":{}}'));
  assert.throws(() => agent(defaults, { ...f.host, pool: "\0" }, f.root));
});

test("suite commands enforce trust, distinct slots and exclusive review files", async (t) => {
  const f = await fixture(t);
  await f.command("init", "--out", f.suite);
  assert.deepEqual(JSON.parse(await readFile(f.suite, "utf8")), defaults);
  await assert.rejects(f.command("init", "--out", f.suite), /new output/);
  await assert.rejects(f.command("run", ...f.flags), /trust-project/);
  await assert.rejects(f.command("launchd", ...f.flags, "--out", f.plist), /trust-project/);
  await assert.rejects(f.command("run", ...f.flags, "--trust-project", "--machines", "5"), /slot/);
  await assert.rejects(f.command("run", ...f.flags, "--trust-project", "--slot", "2"), /slot/);
  await assert.rejects(f.command("preview", "--machines", "2", "--machines", "3"), { code: 3 });
  await assert.rejects(
    f.command("tick", ...f.flags, "--trust-project", "--fingerprint", "old"),
    /changed/,
  );
  assert.deepEqual(await readdir(f.home), ["suite.json"]);
  await mkdir(f.project);
  await mkdir(f.artifact);
  await mkdir(f.pool);
  await mkdir(join(f.home, "LaunchAgents"));
  await symlink(join(f.home, "LaunchAgents"), join(f.home, "alias"));
  await assert.rejects(
    f.command(
      "launchd",
      ...f.flags,
      "--trust-project",
      "--out",
      join(f.home, "alias", "auto.plist"),
    ),
    /review folder/,
  );
  assert.deepEqual(await readdir(join(f.home, "LaunchAgents")), []);
  const nested = join(f.home, "nested");
  await symlink(f.artifact, nested);
  const flags = f.flags.map((x) => (x === f.pool ? nested : x));
  await assert.rejects(f.command("run", ...flags, "--trust-project"), /outside the project/);
  await assert.rejects(
    f.command("launchd", ...flags, "--trust-project", "--out", f.plist),
    /outside the project/,
  );
  assert.deepEqual(await readdir(f.artifact), []);
});

test("a UTC check ignores stale wake-ups and skips duplicate scheduled invocations", async (t) => {
  const f = await fixture(t);
  const suite = { ...defaults, offsetMinutes: 15 };
  const start = utcStart(suite, Date.parse("2027-01-01T00:14:59.999Z"));
  assert.equal(start, Date.parse("2026-12-31T21:15Z"));
  assert.equal(validTick(start, start - 1), false);
  assert.equal(validTick(start, start + 119999), true);
  assert.equal(validTick(start, start + 120000), false);
  assert.equal(await due(suite, f.host, Date.parse("2026-12-31T00:01Z")), false);
  assert.equal(await due(suite, f.host, Date.parse("2026-12-31T00:15Z")), true);
  assert.equal(await due(suite, f.host, Date.parse("2026-12-31T03:16Z")), true);
  assert.equal(await due(suite, f.host, Date.parse("2026-12-31T03:17Z")), false);
  await mkdir(join(f.pool, "2026-12-31T03-15Z.election", "slot-1"), { recursive: true });
  assert.equal(await due(suite, f.host, Date.parse("2026-12-31T03:16Z")), false);
});

test("an invalid or delayed cycle cannot reserve the pool or claim a slot", async (t) => {
  const f = await fixture(t);
  await Promise.all([f.project, f.artifact, f.pool].map((path) => mkdir(path)));
  const cycle = (...args: string[]) =>
    execute(
      process.execPath,
      [
        "--import",
        "tsx",
        "scripts/cycle.ts",
        "--project",
        f.project,
        "--pool",
        f.pool,
        "--artifact",
        f.artifact,
        "--trust-project",
        ...args,
      ],
      f.options,
    );
  await assert.rejects(cycle("--machines", "5"), /unique slot/);
  await assert.rejects(cycle("--slot", "1", "--slot", "2"), /only once/);
  await assert.rejects(cycle("--batch", "0"), /batch/);
  await assert.rejects(cycle("--selection-digest", "typo"), /selection digest/);
  await assert.rejects(cycle("--batch", "0x10"), /whole number/);
  await assert.rejects(cycle("--tick-start", "12345"), /Scheduled tick expired/);
  assert.deepEqual(await readdir(f.pool), []);
});

test("workers agree on one live UTC window while later cycles can change the schedule", async (t) => {
  const f = await fixture(t);
  const start = Date.parse("2026-12-31T21:15Z");
  const window = {
    start,
    deadline: start + 180 * 60000,
    machines: 5,
    target: "macOS",
    batch: 20,
    minimumTests: 1,
    estimateSeconds: 60,
    elect: true,
  };
  const dir = join(f.pool, ".relay-windows");
  await mkdir(join(dir, ".opening-crash"), { recursive: true });
  await Promise.all(Array.from({ length: 12 }, () => reserveWindow(f.pool, window)));
  assert.deepEqual((await readdir(dir)).sort(), [".opening-crash", "1"]);
  for (const change of [
    { machines: 6 },
    { target: "Other" },
    { batch: 10 },
    { minimumTests: 800 },
    { elect: false },
    { selectionDigest: "b".repeat(64) },
    { estimateSeconds: 30 },
    { deadline: window.deadline + 60000 },
  ]) {
    await assert.rejects(reserveWindow(f.pool, { ...window, ...change }), /disagree/);
  }
  await assert.rejects(reserveWindow(f.pool, { ...window, start: start + 60000 }), /overlaps/);
  await reserveWindow(f.pool, {
    ...window,
    start: window.deadline,
    deadline: window.deadline + 3600000,
    machines: 1,
  });
  await assert.rejects(reserveWindow(f.pool, window), /overlaps/);
  assert.deepEqual((await readdir(dir)).sort(), [".opening-crash", "1", "2"]);
  await writeFile(join(dir, "2", "settings.json"), "{}");
  await assert.rejects(reserveWindow(f.pool, window), /Invalid scheduled window/);
});

test("two overlapping schedules starting concurrently cannot both elect planners", async (t) => {
  const f = await fixture(t);
  await mkdir(f.pool);
  const start = Date.parse("2026-12-31T21:15Z");
  const reserve = (offset: number) =>
    reserveWindow(f.pool, {
      start: start + offset,
      deadline: start + offset + 180 * 60000,
      machines: 1,
      target: "macOS",
      batch: 20,
      minimumTests: 1,
      estimateSeconds: 60,
      elect: false,
    });
  const outcomes = await Promise.allSettled([reserve(0), reserve(60000)]);
  assert.equal(outcomes.filter((outcome) => outcome.status === "fulfilled").length, 1);
  assert.match(
    outcomes.find((outcome) => outcome.status === "rejected")!.reason.message,
    /overlap/,
  );
  assert.deepEqual(await readdir(join(f.pool, ".relay-windows")), ["1"]);
});

test(
  "the reviewed launchd arguments and a manual cycle both run the offline project once",
  { timeout: 100000 },
  async (t) => {
    const f = await fixture(t);
    await mkdir(join(f.project, "tests"), { recursive: true });
    await symlink(join(f.root, "node_modules"), join(f.project, "node_modules"), "dir");
    await writeFile(join(f.project, "package.json"), '{"name":"offline","type":"module"}');
    await writeFile(
      join(f.project, "e2e.config.ts"),
      'export default {targets:[{name:"macOS",platform:"macos"}]}',
    );
    await writeFile(
      join(f.project, "tests", "offline.e2e.ts"),
      'import {test,expect} from "e2e"; test("offline",async()=>expect(1).toBe(1));',
    );
    await mkdir(join(f.artifact, "Contents"), { recursive: true });
    await writeFile(join(f.artifact, "Contents", "Info.plist"), "fixture");
    await mkdir(f.pool);
    const suite = { ...defaults, offsetMinutes: Math.floor(Date.now() / 60000) % 180 };
    await writeFile(f.suite, JSON.stringify(suite));
    const launch = await f.command("launchd", ...f.flags, "--trust-project", "--out", f.plist);
    const generated = JSON.parse(launch.stdout);
    assert.equal(generated.installed, false);
    assert.deepEqual(await readdir(f.pool), []);
    const xml = await readFile(f.plist, "utf8");
    assert.match(xml, /a &amp; b/);
    assert.doesNotMatch(xml, /RunAtLoad|KeepAlive|EnvironmentVariables/);
    if (process.platform === "darwin") {
      await execute("/usr/bin/plutil", ["-lint", f.plist]);
      const plist = JSON.parse(
        (await execute("/usr/bin/plutil", ["-convert", "json", "-o", "-", f.plist])).stdout,
      );
      assert.equal(plist.Label, generated.label);
      assert.equal(plist.LimitLoadToSessionType, "Aqua");
      assert.equal(plist.StartInterval, 60);
      const [node, ...args] = plist.ProgramArguments;
      assert.equal(node, process.execPath);
      assert.ok(args.includes(f.project));
      const tick = () => execute(node, args, { ...f.options, cwd: plist.WorkingDirectory });
      const result = await tick();
      assert.equal(JSON.parse(result.stdout.trim().split("\n").at(-1)!).status, "passed");
      assert.equal((await tick()).stdout, "");
      await writeFile(f.suite, JSON.stringify({ ...suite, batch: 1 }));
      await assert.rejects(tick(), /changed/);
    }
    const manual = join(f.home, "manual");
    await mkdir(manual);
    const attempt = (pool: string, machines: number, slot: number) =>
      f.command(
        "run",
        ...f.flags.map((x) => (x === f.pool ? pool : x)),
        "--machines",
        String(machines),
        "--slot",
        String(slot),
        "--trust-project",
      );
    const run = await attempt(manual, 5, 3);
    const events = run.stdout
      .trim()
      .split("\n")
      .map((x) => JSON.parse(x));
    assert.equal(events[0].coordinator, 3);
    assert.equal(
      Date.parse(events[0].deadline),
      utcStart(suite, Date.now()) + suite.periodMinutes * 60000,
    );
    assert.equal(events.at(-1).status, "passed");
    assert.equal(events.at(-1).completedCases, 1);

    // Even a valid plan in the right window must match the planner's dispatch.
    const dispatch = join(events[0].run + ".election", "planner", "dispatch.json");
    await writeFile(dispatch, JSON.stringify({ digest: "0".repeat(64) }));
    await assert.rejects(attempt(manual, 5, 4), /disagree with the current plan/);
    assert.ok(!(await readdir(events[0].run)).includes("started-4"));

    const sealed = join(f.home, "sealed");
    await mkdir(sealed);
    await writeFile(f.suite, JSON.stringify({ ...suite, selectionDigest: "e".repeat(64) }));
    await assert.rejects(attempt(sealed, 1, 1), /differ from the reviewed selection/);
    assert.equal(
      (await readdir(sealed)).some((dir) => dir.endsWith("Z")),
      false,
    );

    // Discovery can take long enough that the decision changes mid-shard.
    // The coordinator must notice before actions and before waiting for an absent peer.
    const drift = join(f.home, "drift");
    const window = join(drift, windowName(utcStart(suite, Date.now())));
    const decision = join(window + ".election", "planner", "dispatch.json");
    const action = join(f.home, "action");
    await mkdir(drift);
    await writeFile(f.suite, JSON.stringify(suite));
    await writeFile(
      join(f.project, "tests", "offline.e2e.ts"),
      `
      import {test} from "e2e";
      import {existsSync,writeFileSync} from "node:fs";
      const path = ${JSON.stringify(decision)};
      if (existsSync(path)) writeFileSync(path, JSON.stringify({ failed: true }));
      test("offline",async()=>{ writeFileSync(${JSON.stringify(action)}, "ran"); });
    `,
    );
    await assert.rejects(attempt(drift, 2, 1), /Coordinator decision changed/);
    for (const file of [action, join(window, "index.html"), join(window, "junit.xml")])
      await assert.rejects(readFile(file), { code: "ENOENT" });

    const guarded = join(f.home, "guarded");
    await mkdir(guarded);
    await writeFile(f.suite, JSON.stringify({ ...suite, minimumTests: 2 }));
    const results = await Promise.allSettled([attempt(guarded, 2, 1), attempt(guarded, 2, 2)]);
    const failures = results
      .map((result) => {
        assert.equal(result.status, "rejected");
        assert.equal(result.reason.code, 3);
        return result.reason.stderr;
      })
      .join("\n");
    assert.match(failures, /below the required minimum of 2/);
    assert.match(failures, /coordinator could not create a plan/);
    assert.deepEqual(
      (await readdir(guarded)).filter(
        (name) => !name.startsWith(".") && !name.endsWith(".election"),
      ),
      [],
    );
  },
);

test("five-hour previews match worker windows across midnight with no extra run", () => {
  const suite = parseSuite('{"version":1,"periodMinutes":300,"offsetMinutes":17}');
  const starts: number[] = [];
  for (let day = 0; day < 5; day++) {
    const now = Date.UTC(2026, 11, 30 + day, 23, 59);
    const plan = preview(suite, 1, 1, now);
    assert.equal(plan.repeatsDaily, false);
    for (const time of plan.startsUtc) {
      const start = Date.parse(plan.scheduleDateUtc + "T" + time + ":00Z");
      assert.equal(utcStart(suite, start), start);
      assert.equal(utcStart(suite, start - 1), start - 18_000_000);
      starts.push(start);
    }
  }
  assert.equal(starts.length, 24);
  for (const [i, start] of starts.entries()) assert.equal(start, starts[0]! + i * 18_000_000);
});
