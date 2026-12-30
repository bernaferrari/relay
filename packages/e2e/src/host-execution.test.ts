import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { createFleet } from "./fleet.js";
import { fingerprint } from "./fleet-plan.js";
import { inspectPart, part, readPlan } from "./fleet-report.js";
import { UnconfirmedWorkerExit, watchProcessGroup } from "./host-execution-group.js";
import { ChildProcess } from "node:child_process";
import { executeHostShard, type HostShardInput } from "./host-execution.js";

async function fixture(t: TestContext) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "relay-host-worker-")));
  const project = join(root, "project"),
    artifact = join(root, "fixture.app"),
    run = join(root, "planned"),
    log = join(root, "executions"),
    login = join(root, "login");
  const original = {
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    RELAY_HOST_TEST_SECRET: process.env.RELAY_HOST_TEST_SECRET,
    RELAY_QA_LAB_WORKER: process.env.RELAY_QA_LAB_WORKER,
  };
  const descendant = `
    const fs=require('node:fs');
    process.on("SIGINT",()=>fs.writeFileSync(${JSON.stringify(join(root, "interrupted"))}, "interrupted"));
    fs.writeFileSync(${JSON.stringify(join(root, "descendant"))},String(process.pid));
    setTimeout(()=>process.exit(0), 15000);
  `;
  t.after(async () => {
    for (const [key, value] of Object.entries(original))
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(root, { recursive: true, force: true });
  });
  await mkdir(join(project, "tests"), { recursive: true });
  await mkdir(join(artifact, "Contents"), { recursive: true });
  await mkdir(login);
  process.env.HOME = login;
  process.env.TMPDIR = root;
  assert.equal(homedir(), login);
  delete process.env.RELAY_HOST_TEST_SECRET;
  delete process.env.RELAY_QA_LAB_WORKER;
  await writeFile(join(artifact, "Contents/Info.plist"), "fixture");
  await symlink(join(import.meta.dirname, "../node_modules"), join(project, "node_modules"), "dir");
  await writeFile(join(project, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(
    join(project, "e2e.config.ts"),
    `
    import {existsSync,writeFileSync} from "node:fs";
    import {spawn} from "node:child_process";
    if(process.env.RELAY_HOST_TEST_SECRET)throw Error("Discovery inherited a worker secret");
    const helperFile=${JSON.stringify(join(root, "discovery-helper"))};
    if(existsSync(${JSON.stringify(join(root, "discovery-orphan"))})&&!existsSync(helperFile)){
      const helper=spawn(process.execPath,["-e","setTimeout(()=>{},15000)"],{stdio:"ignore"});
      helper.unref();
      writeFileSync(helperFile,String(helper.pid));
    }
    export default {targets:[{name:"macOS",platform:"macos"}],cache:"off"}`,
  );
  await writeFile(
    join(project, "tests/offline.e2e.ts"),
    `
    import { test, expect } from "e2e";
    import { appendFileSync,existsSync,writeFileSync } from "node:fs";
    import { spawn } from "node:child_process";
    import { homedir,tmpdir } from "node:os";
    import { join } from "node:path";
    for(let i=0;i<2;i++)test("offline "+i,async()=>{
      const home=homedir(),profile=process.env.RELAY_FLEET_USER_DATA;
      const run={i,home,profile,pid:process.pid,tmp:tmpdir(),cache:process.env.XDG_CACHE_HOME,secret:!!process.env.RELAY_HOST_TEST_SECRET};
      appendFileSync(${JSON.stringify(log)},JSON.stringify(run)+"\\n");
      if(existsSync(${JSON.stringify(join(root, "orphan"))})){
        const script='require("node:fs").writeFileSync('+JSON.stringify(${JSON.stringify(join(root, "helper"))})+',String(process.pid)); setTimeout(()=>{},15000);';
        spawn(process.execPath,["-e",script],{stdio:"ignore"}).unref();
        while(!existsSync(${JSON.stringify(join(root, "helper"))})) await new Promise(resolve=>setTimeout(resolve,20));
      }
      if(existsSync(${JSON.stringify(join(root, "pause"))})){
        spawn(process.execPath,["-e",${JSON.stringify(descendant)}],{stdio:"ignore"}).unref();
        await new Promise(resolve=>setTimeout(resolve,10000));
        writeFileSync(${JSON.stringify(join(root, "late-action"))},"unexpected");
      }
      if(profile){
        expect(existsSync(join(profile,"state"))).toBe(false);
        writeFileSync(join(profile,"state"),"fixture");
      }
      expect(process.env.RELAY_FLEET_ARTIFACT).toBe(${JSON.stringify(artifact)});
    });`,
  );
  const common = { project, artifact, target: "macOS", trust: "trusted-project" as const };
  const { digest } = await createFleet({
    ...common,
    run,
    machines: 2,
    batch: 1,
    minutes: 3,
    estimateSeconds: 1,
  });
  const plan = await readPlan(run);
  assert.equal(plan.shards.length, 2);
  process.env.RELAY_HOST_TEST_SECRET = "test-only";
  let launches = 0;
  const input: HostShardInput = {
    ...common,
    plan,
    digest,
    index: 2,
    slot: 1,
    directory: join(root, "attempt"),
    isolation: "workspace",
    signal: new AbortController().signal,
    beforeLaunch: async () => {
      assert.ok(existsSync(join(login, ".relay", "desktop-worker.lock")));
      assert.ok(existsSync(join(root, "attempt", "shard-2", "owner.json")));
      launches++;
    },
  };
  return { input, root, log, login, launches: () => launches };
}

test("one grant runs only the selected upstream shard, with a clean home and persistent evidence", async (t) => {
  const { input, root, log, login, launches } = await fixture(t);
  const first = await executeHostShard(input);
  assert.equal(launches(), 1);
  assert.equal(first.receipt.planDigest, input.digest);
  assert.equal(first.receipt.slot, input.slot);
  assert.deepEqual(await readFile(join(input.directory, "shard-2/report.json")), first.report);
  assert.equal(
    (await inspectPart(part(input.directory, 2), input.plan, input.plan.shards[1])).status,
    "passed",
  );
  assert.equal(existsSync(join(input.directory, "shard-1")), false);
  assert.equal(existsSync(join(login, ".relay/desktop-worker.lock")), false);
  assert.equal(
    existsSync(join(input.project, first.receipt.artifactDirectory, "report.json")),
    true,
  );
  assert.equal(fingerprint(await readPlan(input.directory)), input.digest);
  await assert.rejects(executeHostShard(input), /EEXIST/);
  assert.equal(launches(), 1);
  await executeHostShard({ ...input, directory: join(root, "attempt-2"), index: 1 });
  const rows = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.equal(rows.length, 2);
  assert.notEqual(rows[0].i, rows[1].i);
  assert.notEqual(rows[0].home, rows[1].home);
  for (const row of rows) {
    assert.notEqual(row.home, login);
    assert.equal(row.secret, false);
    assert.equal(row.profile, join(row.home, "app-data"));
    assert.equal(row.tmp, join(row.home, "tmp"));
    assert.equal(row.cache, join(row.home, ".cache"));
    assert.ok(row.home.startsWith(join(root, "relay-home-")));
    assert.equal(existsSync(row.home), false);
  }
});

test("a lost authorization or cancellation at the launch boundary never executes a test", async (t) => {
  const { input, root, log } = await fixture(t);
  let calls = 0;
  await assert.rejects(
    executeHostShard({
      ...input,
      beforeLaunch: async () => {
        calls++;
        throw Error("grant lost");
      },
    }),
    /grant lost/,
  );
  const ctrl = new AbortController();
  const cancelled = join(root, "cancelled");
  await assert.rejects(
    executeHostShard({
      ...input,
      directory: cancelled,
      signal: ctrl.signal,
      beforeLaunch: async () => {
        calls++;
        ctrl.abort(Error("cancelled"));
      },
    }),
    /cancelled/,
  );
  assert.equal(calls, 2);
  for (const dir of [input.directory, cancelled]) {
    assert.deepEqual((await readdir(dir)).sort(), ["plan.json", "shard-2"]);
    assert.deepEqual(await readdir(join(dir, "shard-2")), ["owner.json"]);
  }
  assert.equal(existsSync(log), false);
});

test("dedicated sessions retain login state while untrusted, stale or changed inputs never request launch", async (t) => {
  const { input, root, log, login, launches } = await fixture(t);
  const signal = AbortSignal.abort(Error("cancelled early"));
  await assert.rejects(executeHostShard({ ...input, signal }), /cancelled early/);
  await assert.rejects(executeHostShard({ ...input, index: 3 }), /Invalid coordinator/);
  await assert.rejects(
    executeHostShard({ ...input, trust: undefined } as unknown as HostShardInput),
    /Invalid coordinator/,
  );
  await assert.rejects(executeHostShard({ ...input, digest: "0".repeat(64) }), /Invalid or stale/);
  await assert.rejects(
    executeHostShard({ ...input, directory: join(input.project, "raw") }),
    /outside pinned/,
  );
  assert.equal(existsSync(input.directory), false);
  await executeHostShard({ ...input, isolation: "dedicated" });
  assert.equal(launches(), 1);
  const rows = JSON.parse(await readFile(log, "utf8"));
  assert.equal(rows.home, login);
  assert.equal(rows.secret, false);
  assert.equal(rows.profile, undefined);
  await writeFile(join(input.artifact, "Contents/Info.plist"), "changed");
  await assert.rejects(
    executeHostShard({ ...input, directory: join(root, "changed") }),
    /inputs differ/,
  );
  assert.equal(launches(), 1);
});

test("a second workspace cannot bypass the logged-in worker lock", async (t) => {
  const { input, root, log } = await fixture(t);
  let called = false;
  await assert.rejects(
    executeHostShard({
      ...input,
      beforeLaunch: async () => {
        await assert.rejects(
          executeHostShard({
            ...input,
            directory: join(root, "overlap"),
            index: 1,
            beforeLaunch: async () => {
              called = true;
            },
          }),
          /Occupied worker lock/,
        );
        throw Error("stop first assignment");
      },
    }),
    /stop first assignment/,
  );
  assert.equal(called, false);
  assert.equal(existsSync(log), false);
  assert.deepEqual(
    (await readdir(root)).filter((name) => name.startsWith("relay-home-")),
    [],
  );
});

test("losing the lease stops the runner and a grandchild ignoring SIGINT before releasing the lock", async (t) => {
  if (process.platform === "win32") return t.skip("Requires POSIX process groups");
  const { input, root, log, login, launches } = await fixture(t);
  const controller = new AbortController();
  await writeFile(join(root, "pause"), "");
  const running = assert.rejects(
    executeHostShard({ ...input, signal: controller.signal }),
    /lease lost/,
  );
  try {
    const timeout = AbortSignal.timeout(20000);
    while (!existsSync(join(root, "descendant"))) await sleep(25, undefined, { signal: timeout });
    assert.ok(existsSync(join(login, ".relay", "desktop-worker.lock")));
  } finally {
    controller.abort(Error("lease lost"));
    await running;
  }
  const row = JSON.parse(await readFile(log, "utf8"));
  assert.equal(launches(), 1);
  assert.throws(() => process.kill(row.pid, 0), { code: "ESRCH" });
  const pid = Number(await readFile(join(root, "descendant"), "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(existsSync(join(root, "interrupted")), true);
  assert.equal(existsSync(row.home), false);
  assert.equal(existsSync(join(root, "late-action")), false);
  assert.equal(existsSync(join(login, ".relay", "desktop-worker.lock")), false);
  assert.equal(existsSync(join(input.directory, "shard-2", "result.json")), false);
});

test("a passing runner cannot leave a background helper on the desktop for the next shard", async (t) => {
  if (process.platform === "win32") return t.skip("Requires POSIX process groups");
  const { input, root, login } = await fixture(t);
  await writeFile(join(root, "orphan"), "");
  await assert.rejects(executeHostShard(input), /left a background process/);
  const pid = Number(await readFile(join(root, "helper"), "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(existsSync(join(login, ".relay/desktop-worker.lock")), false);
  assert.equal(existsSync(join(input.directory, "shard-2", "result.json")), false);
});

test("a discovery helper cannot remain active or cross the desktop launch boundary", async (t) => {
  if (process.platform === "win32") return t.skip("Requires POSIX process groups");
  const { input, root, log, login, launches } = await fixture(t);
  await writeFile(join(root, "discovery-orphan"), "");
  await assert.rejects(executeHostShard(input), /left a background process/);
  const pid = Number(await readFile(join(root, "discovery-helper"), "utf8"));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(launches(), 0);
  assert.equal(existsSync(log), false);
  assert.equal(existsSync(join(login, ".relay/desktop-worker.lock")), false);
});

test("transient group permission errors require positive confirmation of exit", async (t) => {
  if (process.platform === "win32") return t.skip("Requires POSIX process groups");
  const child = Object.assign(new ChildProcess(), { pid: 12345 });
  type Signal = Parameters<typeof process.kill>[1];
  const signals: Signal[] = [];
  t.mock.method(process, "kill", (pid: number, signal: Signal) => {
    assert.equal(pid, -12345);
    signals.push(signal);
    if (signals.length === 1) return true;
    throw Object.assign(Error("group probe"), { code: signals.length === 2 ? "EPERM" : "ESRCH" });
  });
  const group = watchProcessGroup(child)!;
  group.cancel();
  assert.equal(await group.settled(), undefined);
  assert.deepEqual(signals, ["SIGINT", 0, 0]);
});

test("unconfirmed process cleanup leaves durable desktop and slot locks for inspection", async (t) => {
  const { input, root, login } = await fixture(t);
  const lock = join(login, ".relay", "desktop-worker.lock");
  await assert.rejects(
    executeHostShard({
      ...input,
      beforeLaunch: async () => {
        throw new UnconfirmedWorkerExit();
      },
    }),
    UnconfirmedWorkerExit,
  );
  assert.ok(existsSync(join(lock, "worker.json")));
  assert.ok(existsSync(join(input.directory, "slot-1", "worker.json")));
  await assert.rejects(
    executeHostShard({ ...input, directory: join(root, "second") }),
    /Occupied worker lock/,
  );
});

test("a failure subset asks upstream for its literal titles and runs only the authorized cases", async (t) => {
  const { input, log } = await fixture(t);
  const plan = {
    ...input.plan,
    failureSource: input.digest,
    shards: [{ ...input.plan.shards[1]!, index: 1 }],
  };
  let launches = 0;
  const result = await executeHostShard({
    ...input,
    index: 1,
    plan,
    digest: fingerprint(plan),
    beforeLaunch: async () => {
      launches++;
    },
  });
  assert.equal(launches, 1);
  assert.equal(JSON.parse((await readFile(log, "utf8")).trim()).i, 1);
  assert.deepEqual(
    JSON.parse(result.report.toString())
      .run.results.filter((r: { selected: boolean }) => r.selected)
      .map((r: { id: string }) => r.id),
    plan.shards[0].ids,
  );
});
