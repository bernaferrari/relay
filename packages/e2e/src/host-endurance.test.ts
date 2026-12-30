import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createFleet } from "./fleet.js";
import { fingerprint, rehearsalTarget } from "./fleet-plan.js";
import { readPlan } from "./fleet-report.js";
import { exportHost, workHost } from "./host-client.js";
import { initHost, readHostConfig } from "./host-config.js";
import { hostClient, startCoordinator, type HostRequest } from "./host-http.js";
import { HostError, workerLeaseMs, type HostSnapshot } from "./host-model.js";
import { openHostStorage } from "./host-storage.js";

// Repeat locally with RELAY_HOST_TEST_CYCLES=25. No GUI or existing database
// is touched. A write outside the checkout witnesses every test invocation.
async function harness(t: TestContext, serial = false) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "relay-endurance-")));
  const project = join(root, "project"),
    artifact = join(root, "fixture"),
    dir = join(root, "config"),
    log = join(root, "invocations"),
    home = join(root, "home");
  const before = {
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    RELAY_QA_LAB_WORKER: process.env.RELAY_QA_LAB_WORKER,
  };
  t.after(async () => {
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(root, { force: true, recursive: true });
  });
  await mkdir(home);
  process.env.HOME = home;
  process.env.TMPDIR = root;
  delete process.env.RELAY_QA_LAB_WORKER;
  await mkdir(join(project, "tests"), { recursive: true });
  await symlink(join(import.meta.dirname, "../node_modules"), join(project, "node_modules"), "dir");
  await writeFile(artifact, "offline");
  await writeFile(join(project, "package.json"), JSON.stringify({ type: "module" }));
  await writeFile(
    join(project, "e2e.config.ts"),
    `export default {targets:[{name:${JSON.stringify(rehearsalTarget)},platform:"macos"}],cache:"off"};`,
  );
  await writeFile(
    join(project, "tests/offline.e2e.ts"),
    `
    import {test,expect} from "e2e";
    import {appendFileSync,writeFileSync,existsSync} from "node:fs";
    import {join} from "node:path";
    ${
      serial
        ? `
      const log = ${JSON.stringify(log)};
      const note = name => appendFileSync(log,name+"\\n");
      test("independent",async()=>note("outside"));
      test.describe("serial [1].*", {serial:true}, ()=>{
        test("prepare",async()=>note("prepare"));
        test("fails once",async()=>{
          note("body");
          const marker=log+".marker";
          const first=!existsSync(marker);
          writeFileSync(marker,"ready");
          expect(first).toBe(false);
        });
        test("continue",async()=>note("continue"));
      });
    `
        : `
    test("clean workspace",async()=>{
      const profile=process.env.RELAY_FLEET_USER_DATA;
      appendFileSync(${JSON.stringify(log)},profile+"\\n");
      expect(existsSync(join(profile,"state"))).toBe(false);
      writeFileSync(join(profile,"state"),"fixture");
    });
    `
    }
  `,
  );
  const common = { project, artifact, target: rehearsalTarget, trust: "trusted-project" as const };
  const run = join(root, "plan");
  await createFleet({
    ...common,
    run,
    machines: 1,
    batch: serial ? 4 : 1,
    minutes: 5,
    estimateSeconds: 1,
  });
  const template = await readPlan(run);
  await initHost({ dir, workers: 1, targets: [common.target], port: 8790 });
  const settings = await readHostConfig(join(dir, "server.json"));
  let offset = 0;
  async function start() {
    const db = await openHostStorage(settings.storage);
    const server = await startCoordinator(
      { ...settings, port: 0 },
      {
        ...db,
        transaction: (fn) =>
          db.transaction((tx) => fn({ ...tx, now: async () => (await tx.now()) + offset })),
      },
    );
    const client = (token: string) => hostClient({ url: "http://127.0.0.1:" + server.port, token });
    return {
      workerConfig: { url: "http://127.0.0.1:" + server.port, token: settings.workers[0]!.token },
      operator: client(settings.operator),
      worker: client(settings.workers[0]!.token),
      close: async () => {
        await server.close();
        await db.close();
      },
    };
  }
  let service = await start();
  t.after(() => service.close());
  return {
    root,
    log,
    expireLease: () => {
      offset += workerLeaseMs + 1;
    },
    input: {
      ...common,
      watch: false,
      isolation: "workspace" as const,
      directory: join(root, "receipts"),
      signal: new AbortController().signal,
    },
    async submit(jobId: string) {
      const createdAt = Date.now(),
        plan = { ...template, createdAt, deadline: createdAt + 300000 };
      return service.operator({ action: "submit", plan, digest: fingerprint(plan), jobId });
    },
    get service() {
      return service;
    },
    restart: async () => {
      await service.close();
      service = await start();
    },
    status: () => service.operator<HostSnapshot>({ action: "status" }),
  };
}

test("repeated loopback runs recover lost poll, renewal and delivery replies across restart without duplicate launches", async (t) => {
  const cycles = Number(process.env.RELAY_HOST_TEST_CYCLES ?? 2);
  assert.ok(Number.isSafeInteger(cycles) && cycles >= 1 && cycles <= 10000);
  const lab = await harness(t);
  for (let n = 0; n < cycles; n++) {
    const jobId = "cycle-" + n;
    await lab.submit(jobId);
    let launched = 0,
      replayed = false,
      recoveryConfirmed = false;
    let lostPoll = true,
      lostRenew = true,
      lostFinish = 2;
    const evidence = new Set<string>();
    async function call<T>(req: HostRequest, signal?: AbortSignal) {
      const response = await lab.service.worker<T>(req, signal);
      if (req.action === "poll" && lostPoll) {
        lostPoll = false;
        await lab.restart();
        throw new HostError("poll response lost", 503);
      }
      if (req.action === "poll" && (response as { replayed?: boolean }).replayed) replayed = true;
      if (req.action === "renew" && replayed) recoveryConfirmed = true;
      if (req.action === "begin") {
        assert.ok(
          replayed && recoveryConfirmed,
          "A recovered grant must be renewed before launch.",
        );
        launched++;
      }
      if (req.action === "renew" && launched && lostRenew) {
        lostRenew = false;
        throw new HostError("renewal response lost", 502);
      }
      if (req.action === "finish") {
        evidence.add(fingerprint(req));
        if (lostFinish > 0) {
          if (lostFinish === 2) await lab.restart();
          lostFinish--;
          throw new HostError("acknowledgement lost", 504);
        }
      }
      return response;
    }
    assert.deepEqual(await workHost(call, lab.input), { state: "idle", completed: 1, failed: 0 });
    assert.equal(launched, 1);
    assert.equal(evidence.size, 1);
    assert.equal(lostFinish, 0);
    assert.equal(lostRenew, false);
    const release = await exportHost(lab.service.operator, jobId, join(lab.root, "export-" + n));
    assert.equal(release.status, "passed");
    assert.equal(release.completedCases, 1);
    const profiles = (await readFile(lab.log, "utf8")).trim().split("\n");
    assert.equal(profiles.length, n + 1);
    assert.equal(new Set(profiles).size, n + 1);
    assert.deepEqual(
      (await readdir(lab.root)).filter((name) => name.startsWith("relay-home-")),
      [],
    );
    const { workers } = await lab.status();
    assert.ok(workers.every((w) => !w.online && !w.draining && !w.quarantined && !w.jobId));
  }
  t.diagnostic(
    `${cycles} clean cycles with ${cycles * 2} coordinator restarts and ${cycles * 4} lost replies`,
  );
});

test("losing a launch reply never retries the launch, even after restarting both worker and coordinator", async (t) => {
  const lab = await harness(t);
  const jobId = randomUUID();
  await lab.submit(jobId);
  let attempts = 0;
  async function call<T>(req: HostRequest, signal?: AbortSignal) {
    const response = await lab.service.worker<T>(req, signal);
    if (req.action === "begin") {
      attempts++;
      throw new HostError("launch reply lost", 503);
    }
    return response;
  }
  await assert.rejects(workHost(call, lab.input), /launch reply lost/);
  assert.equal(attempts, 1);
  await lab.restart();
  await assert.rejects(workHost(lab.service.worker, lab.input), /Worker held/);
  const status = await lab.status();
  assert.equal(status.workers[0]?.quarantined, true);
  assert.equal(status.jobs[0]?.status, "blocked");
  await assert.rejects(readFile(lab.log), { code: "ENOENT" });
});

test("two browser operators and a replayed request after a restart execute one verified successor", async (t) => {
  const lab = await harness(t);
  const jobId = "smoke";
  await lab.submit(jobId);
  await workHost(lab.service.worker, lab.input);
  const original = (await lab.status()).jobs[0]!;
  assert.equal(original.status, "passed");
  const action = {
    action: "rerun" as const,
    jobId,
    digest: original.digest,
    requestId: randomUUID(),
  };
  const tabs = await Promise.all(
    [action, { ...action, requestId: randomUUID() }].map((request) =>
      lab.service.operator<{ ok: true; jobId: string }>(request),
    ),
  );
  assert.deepEqual(tabs[0], tabs[1]);
  assert.equal(tabs[0]!.ok, true);
  const successor = tabs[0]!.jobId;
  await lab.restart();
  assert.deepEqual(await lab.service.operator(action), tabs[0]);
  const queued = await lab.status();
  assert.equal(queued.jobs.length, 2);
  assert.equal(queued.jobs.find((j) => j.id === jobId)?.rerunJobId, successor);
  assert.equal(queued.jobs.find((j) => j.id === successor)?.rerunOf, jobId);
  assert.deepEqual(await workHost(lab.service.worker, lab.input), {
    state: "idle",
    completed: 1,
    failed: 0,
  });
  for (const id of [jobId, successor]) {
    const release = await exportHost(lab.service.operator, id, join(lab.root, "export-" + id));
    assert.equal(release.status, "passed");
    assert.equal(release.completedCases, 1);
  }
  assert.deepEqual(await lab.service.operator({ ...action, requestId: randomUUID() }), tabs[0]);
  assert.equal((await lab.status()).jobs.length, 2);
  const profiles = (await readFile(lab.log, "utf8")).trim().split("\n");
  assert.equal(profiles.length, 2);
  assert.equal(new Set(profiles).size, 2);
});

test("a worker killed on launch is fenced after lease expiry and a coordinator restart", async (t) => {
  const lab = await harness(t);
  const jobId = "crash";
  await lab.submit(jobId);
  // The child runs the actual worker protocol. Pause after the coordinator
  // commits the launch and before the offline test can change anything.
  const program = `
    import {workHost} from ${JSON.stringify(new URL("./host-client.ts", import.meta.url).href)};
    import {hostClient} from ${JSON.stringify(new URL("./host-http.ts", import.meta.url).href)};
    process.once("message",async({config,input})=>{
      const call=hostClient(config);
      await workHost(async(request,signal)=>{
        const result=await call(request,signal);
        if(request.action==="begin"){
          process.send("launched");
          await new Promise(()=>{});
        }
        return result;
      },{...input,signal:new AbortController().signal});
    });
    setInterval(()=>{},60000);
  `;
  const worker = spawn(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), "--input-type=module", "--eval", program],
    {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        TMPDIR: lab.root,
        E2E_TELEMETRY_DISABLED: "1",
      },
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    },
  );
  const exit = once(worker, "exit");
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const ready = once(worker, "message");
    worker.send({ config: lab.service.workerConfig, input: lab.input });
    const state = await Promise.race([
      ready,
      exit,
      new Promise<never>((_, reject) => {
        timeout = setTimeout(
          () => reject(Error("Worker failed to reach the launch barrier.")),
          60000,
        );
      }),
    ]);
    assert.equal(state[0], "launched");
    assert.equal((await lab.status()).jobs[0]?.status, "running");
  } finally {
    clearTimeout(timeout);
    worker.kill("SIGKILL");
    await exit;
  }
  assert.equal(worker.signalCode, "SIGKILL");
  lab.expireLease();
  await lab.restart();
  const status = await lab.status();
  assert.equal(status.jobs[0]?.status, "blocked");
  assert.equal(status.workers[0]?.quarantined, true);
  await assert.rejects(workHost(lab.service.worker, lab.input), /Worker held/);
  await assert.rejects(readFile(lab.log), { code: "ENOENT" });
  await lab.service.operator({
    action: "acknowledge",
    worker: "mac-1",
    jobId,
    index: 1,
    recoveryId: status.workers[0]?.recoveryId,
  });
  const reviewed = await lab.status();
  assert.equal(reviewed.jobs[0]?.status, "blocked");
  assert.equal(reviewed.workers[0]?.draining, true);
});

test("a failed serial group reruns as a unit, keeping independent passes out of the recovery", async (t) => {
  const lab = await harness(t, true);
  await lab.submit("serial");
  const first = await workHost(lab.service.worker, lab.input);
  assert.equal(first.failed, 1);
  const source = (await lab.status()).jobs[0]!;
  assert.equal(source.status, "failed");
  assert.equal(source.tests, 4);
  assert.equal(source.failedRerunTests, 3);
  const request = {
    action: "rerun" as const,
    scope: "failed" as const,
    jobId: source.id,
    digest: source.digest,
    requestId: randomUUID(),
  };
  const child = await lab.service.operator<{ jobId: string }>(request);
  await lab.restart();
  assert.deepEqual(await lab.service.operator(request), child);
  const retried = await workHost(lab.service.worker, lab.input);
  assert.equal(retried.failed, 0);
  const jobs = (await lab.status()).jobs;
  const retry = jobs.find((j) => j.id === child.jobId)!;
  assert.equal(retry.status, "passed");
  assert.equal(retry.tests, 3);
  assert.equal(retry.failureSubset, true);
  assert.notEqual(retry.selectionDigest, source.selectionDigest);
  assert.equal(jobs.find((j) => j.id === source.id)?.status, "failed");
  assert.deepEqual((await readFile(lab.log, "utf8")).trim().split("\n"), [
    "outside",
    "prepare",
    "body",
    "prepare",
    "body",
    "continue",
  ]);
});
