import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { RelayClient } from "@relay/client";
import { currentE2ERunnerVersion, type FleetCommand } from "@relay/protocol";
import { startServer } from "../index.js";

const variables = [
  "RELAY_FLEET_VIEWER",
  "RELAY_FLEET_OPERATOR",
  "RELAY_FLEET_PROJECT_ID",
  "RELAY_FLEET_ORGANIZATION_ID",
  "RELAY_AUTH_TOKEN",
];
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const token = () => randomBytes(32).toString("base64url");
const scope = { organizationId: "local", projectId: "default" };

async function setup(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "relay-fleet-bridge-"));
  const prev = variables.map((key) => [key, process.env[key]] as const);
  for (const key of variables) delete process.env[key];
  t.after(async () => {
    for (const [key, value] of prev)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    await rm(dir, { recursive: true, force: true });
  });
  const relay = await startServer({ host: "127.0.0.1", port: 0 });
  t.after(() => relay.close());
  const url = "http://127.0.0.1:" + relay.port;
  function client(actorKind: "human" | "agent" = "human", projectId = scope.projectId) {
    return new RelayClient({
      url,
      ...scope,
      projectId,
      auth: { type: "none" },
      actorId: actorKind + ":qa",
      actorKind,
    });
  }
  const human = client();
  const status = () => human.invoke("e2e.fleet.status", {});
  const command = (command: FleetCommand) => human.invoke("e2e.fleet.command", { command });
  const cred = async (name: string, url: string, token: string) => {
    const path = join(dir, name + ".json");
    await writeFile(path, JSON.stringify({ url, token }), { mode: 0o600 });
    return path;
  };
  return { dir, client, url, human, command, status, cred };
}

async function coordinator(t: TestContext, dir: string) {
  const admin = token(),
    viewer = token(),
    worker = token();
  const config = join(dir, "server.json");
  await writeFile(
    config,
    JSON.stringify({
      port: 0,
      operator: admin,
      viewer,
      workers: [{ id: "west", token: worker, targets: ["desktop"], resources: ["lab-west"] }],
      storage: { sqlite: join(dir, "journal.sqlite") },
    }),
    { mode: 0o600 },
  );
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("../../../e2e/scripts/host.ts", import.meta.url)),
      "serve",
      "--config",
      config,
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const ended = once(child, "close");
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    await ended;
  });
  const reader = createInterface({ input: child.stdout });
  const line = await Promise.race([
    once(reader, "line"),
    ended.then(() => {
      throw Error("Coordinator stopped");
    }),
  ]);
  const url = JSON.parse(line[0]).url as string;
  async function send(auth: string, body: Record<string, unknown>) {
    const response = await fetch(url + "/v1/" + body.action, {
      method: "POST",
      headers: { authorization: "Bearer " + auth, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return response.json();
  }
  return { admin, viewer, worker, url, send };
}

test(
  "only a local human on the configured project can use host-owned viewer and operator credentials",
  { timeout: 45000 },
  async (t) => {
    const { dir, url, client, human, status, command, cred } = await setup(t);
    const host = await coordinator(t, dir);
    assert.deepEqual(await status(), { mode: "unconfigured" });
    const read = await cred("viewer", host.url, host.viewer);
    const write = await cred("operator", host.url, host.admin);
    process.env.RELAY_FLEET_VIEWER = read;
    assert.equal((await status()).mode, "viewer");
    assert.equal((await fetch(url + "/e2e/fleet")).status, 403);
    assert.equal(
      (await fetch(url + "/e2e/fleet/command", { method: "POST", body: "{}" })).status,
      403,
    );
    await assert.rejects(client("agent").invoke("e2e.fleet.status", {}), /administrator/);
    await assert.rejects(client("human", "other").invoke("e2e.fleet.status", {}), /administrator/);
    const drain = { action: "drain" as const, worker: "west", expectedRevision: 0 };
    await assert.rejects(command(drain), /operator access/);
    await assert.rejects(human.invoke("e2e.fleet.events", {}), /operator access/);
    process.env.RELAY_FLEET_VIEWER = write;
    assert.equal((await status()).mode, "viewer");
    await assert.rejects(command(drain), /operator access/);
    process.env.RELAY_FLEET_OPERATOR = read;
    await assert.rejects(status(), /one absolute/);
    delete process.env.RELAY_FLEET_VIEWER;
    assert.equal((await status()).mode, "viewer");
    await assert.rejects(command(drain), /operator access/);
    process.env.RELAY_FLEET_OPERATOR = write;
    const s = await status();
    assert.equal(s.mode, "operator");
    assert.equal(s.snapshot.workers[0]?.id, "west");
    for (const secret of [dir, host.admin, host.viewer, host.worker, host.url])
      assert.ok(!JSON.stringify(s).includes(secret));
    await assert.rejects(
      client("agent").invoke("e2e.fleet.command", { command: drain }),
      /administrator/,
    );
    assert.deepEqual(await command(drain), { ok: true });
    await assert.rejects(command(drain), /fleet changed/);
    const drained = await status();
    assert.equal(drained.mode, "operator");
    assert.equal(drained.snapshot.workers[0]!.draining, true);
    const revision = drained.snapshot.workers[0]!.controlRevision!;
    await command({ action: "enable", worker: "west", expectedRevision: revision });
    const { events } = await human.invoke("e2e.fleet.events", {});
    assert.deepEqual(
      events.map((e) => e.action),
      ["enable", "drain"],
    );
    process.env.RELAY_FLEET_PROJECT_ID = "other";
    await assert.rejects(status(), /administrator/);
    assert.equal((await client("human", "other").invoke("e2e.fleet.status", {})).mode, "operator");
  },
);

test(
  "cancellation holds an active worker and acknowledgement must match the precise observed hold",
  { timeout: 45000 },
  async (t) => {
    const { dir, cred, human, command, status } = await setup(t);
    const host = await coordinator(t, dir);
    process.env.RELAY_FLEET_OPERATOR = await cred("operator", host.url, host.admin);
    const jobId = "desktop-1",
      createdAt = Date.now() - 5000;
    const pins = { target: "desktop", projectDigest: hash("project"), artifactDigest: hash("app") };
    const plan = {
      version: 1,
      ...pins,
      createdAt,
      deadline: createdAt + 300000,
      runner: currentE2ERunnerVersion,
      machines: 1,
      inventoryDigest: hash("inventory"),
      shards: [{ index: 1, ids: ["private test case"], estimateMs: 1 }],
    };
    await host.send(host.admin, { action: "submit", jobId, plan, digest: hash(plan) });
    const session = randomUUID();
    const { claim } = (await host.send(host.worker, { action: "poll", pins, session })) as {
      claim: { lease: string };
    };
    const rerun = { action: "rerun" as const, jobId, digest: hash(plan), requestId: randomUUID() };
    await host.send(host.worker, { action: "begin", jobId, index: 1, session, lease: claim.lease });
    await assert.rejects(command(rerun), /fleet changed/);
    await assert.rejects(
      command({ action: "cancel", jobId, digest: hash("stale") }),
      /fleet changed/,
    );
    await command({ action: "cancel", jobId, digest: hash(plan) });
    const held = await status();
    assert.equal(held.mode, "operator");
    const shard = held.snapshot.jobs[0]!.shards[0]!;
    assert.equal(shard.state, "blocked");
    assert.equal(held.snapshot.workers[0]?.quarantined, true);
    await assert.rejects(command(rerun), /fleet changed/);
    const review = {
      action: "acknowledge" as const,
      jobId,
      worker: "west",
      index: 1,
      expectedUpdatedAt: shard.updatedAt,
      confirmStopped: true as const,
    };
    await assert.rejects(
      command({ ...review, expectedUpdatedAt: shard.updatedAt - 1 }),
      /fleet changed/,
    );
    await assert.rejects(command({ ...review, recoveryId: randomUUID() }), /fleet changed/);
    await command(review);
    await assert.rejects(command(review), /fleet changed/);
    const after = await status();
    assert.equal(after.mode, "operator");
    assert.equal(after.snapshot.workers[0]?.draining, true);
    assert.equal(after.snapshot.jobs[0]?.status, "cancelled");
    const { events } = await human.invoke("e2e.fleet.events", { jobId });
    assert.equal(events[0]?.action, "acknowledge");
    await assert.rejects(command({ ...rerun, digest: hash("stale") }), /fleet changed/);
    const operator = process.env.RELAY_FLEET_OPERATOR;
    delete process.env.RELAY_FLEET_OPERATOR;
    process.env.RELAY_FLEET_VIEWER = await cred("viewer", host.url, host.viewer);
    await assert.rejects(command(rerun), /operator access/);
    delete process.env.RELAY_FLEET_VIEWER;
    process.env.RELAY_FLEET_OPERATOR = operator;
    const repeated = await command(rerun);
    assert.deepEqual(repeated, { ok: true, jobId: "rerun-" + rerun.requestId });
    assert.deepEqual(await command(rerun), repeated);
    assert.deepEqual(await command({ ...rerun, requestId: randomUUID() }), repeated);
    const queued = await status();
    assert.equal(queued.mode, "operator");
    assert.equal(queued.snapshot.jobs.length, 2);
    const source = queued.snapshot.jobs.find((j) => j.id === jobId)!;
    const child = queued.snapshot.jobs.find((j) => j.id === repeated.jobId)!;
    assert.equal(source.status, "cancelled");
    assert.equal(source.rerunJobId, child.id);
    assert.equal(child.rerunOf, source.id);
    assert.equal(child.status, "queued");
    assert.equal(child.selectionDigest, source.selectionDigest);
    const audit = await human.invoke("e2e.fleet.events", { jobId });
    assert.equal(audit.events.filter((entry) => entry.action === "rerun").length, 1);
    for (const secret of [
      claim.lease,
      session,
      pins.projectDigest,
      pins.artifactDigest,
      "private test case",
      host.admin,
    ]) {
      assert.ok(!JSON.stringify([held, after, events, queued, audit]).includes(secret));
    }
  },
);

test("malformed responses, reflected tokens, paths and coordinator errors cannot cross the bridge", async (t) => {
  const { dir, cred, status } = await setup(t);
  const secret = token();
  let mode = "bad";
  const proxy = createServer((req, res) => {
    assert.equal(req.url, "/v1/status");
    if (mode === "error")
      res.writeHead(500).end(JSON.stringify({ error: "private diagnostic " + secret }));
    else
      res.writeHead(200).end(
        JSON.stringify({
          access: "operator",
          now: Date.now(),
          incidents: [],
          jobs: [],
          workers:
            mode === "echo"
              ? [
                  {
                    id: secret,
                    targets: ["desktop"],
                    draining: false,
                    online: false,
                    seenAt: null,
                  },
                ]
              : [],
          ...(mode === "bad" ? { privatePath: dir } : {}),
        }),
      );
  });
  proxy.listen(0, "127.0.0.1");
  await once(proxy, "listening");
  t.after(() => {
    proxy.closeAllConnections();
    proxy.close();
  });
  const address = proxy.address();
  assert.ok(address && typeof address === "object");
  const config = await cred("private", "http://127.0.0.1:" + address.port, secret);
  process.env.RELAY_FLEET_OPERATOR = config;
  for (const scenario of ["bad", "echo", "error"]) {
    mode = scenario;
    await assert.rejects(
      status(),
      (e: unknown) =>
        !String(e).includes(secret) &&
        !String(e).includes(dir) &&
        !String(e).includes("private diagnostic") &&
        String(e).includes("coordinator"),
    );
  }
  await chmod(config, 0o644);
  await assert.rejects(status(), /credential file/);
  const symlinked = join(dir, "alias.json");
  await chmod(config, 0o600);
  await symlink(config, symlinked);
  process.env.RELAY_FLEET_OPERATOR = symlinked;
  await assert.rejects(status(), /credential file/);
});

test(
  "assignment stays optimistic, clean recovery is required, and diagnostics stay private",
  { timeout: 45000 },
  async (t) => {
    const { dir, cred, command, status } = await setup(t);
    const host = await coordinator(t, dir);
    process.env.RELAY_FLEET_OPERATOR = await cred("operator", host.url, host.admin);
    const session = randomUUID();
    const pins = { target: "desktop", projectDigest: hash("suite"), artifactDigest: hash("build") };
    const createdAt = Date.now() - 10000;
    async function complete(jobId: string, passed: boolean) {
      const start = createdAt + (passed ? 2000 : 0);
      const plan = {
        version: 1,
        ...pins,
        createdAt: start,
        deadline: start + 300000,
        runner: currentE2ERunnerVersion,
        machines: 1,
        inventoryDigest: hash("inventory"),
        shards: [{ index: 1, ids: ["private-case"], estimateMs: 1 }],
      };
      const digest = hash(plan);
      await host.send(host.admin, { action: "submit", jobId, plan, digest });
      const { claim } = (await host.send(host.worker, { action: "poll", pins, session })) as {
        claim: { lease: string; slot: number };
      };
      const ticket = { session, index: 1, jobId, lease: claim.lease };
      await host.send(host.worker, { ...ticket, action: "begin" });
      const status = passed ? "passed" : "failed";
      const exitCode = passed ? 0 : 1;
      const doc = {
        schemaVersion: "report-1",
        run: {
          id: randomUUID(),
          runner: { name: "e2e", version: currentE2ERunnerVersion },
          startedAt: new Date(start).toISOString(),
          finishedAt: new Date(start + 500).toISOString(),
          targets: [{ id: pins.target }],
          shard: { index: 1, total: 1 },
          status,
          exitCode,
          errors: [],
          results: [
            {
              id: "private-case",
              selected: true,
              targetId: pins.target,
              kind: "test",
              titlePath: ["private-title"],
              file: "private-source.ts",
              status,
              attempts: [
                {
                  index: 0,
                  status,
                  durationMs: 1,
                  cleanup: "complete",
                  secondaryErrors: [],
                  steps: [],
                  ...(passed
                    ? {}
                    : { error: { code: "ASSERTION_FAILED", message: "private-diagnostic" } }),
                },
              ],
            },
          ],
        },
      };
      const receipt = {
        slot: claim.slot,
        artifactDirectory: ".relay/fleet-123456",
        startedAt: start,
        finishedAt: start + 500,
        planDigest: digest,
        exitCode,
        sha256: hash(doc),
      };
      await host.send(host.worker, {
        action: "finish",
        ...ticket,
        receipt,
        report: Buffer.from(JSON.stringify(doc)).toString("base64"),
      });
    }
    await complete("bad", false);
    const snapshot = await status();
    assert.equal(snapshot.mode, "operator");
    assert.doesNotMatch(JSON.stringify(snapshot), /private-(case|title|source|diagnostic)/);
    const incident = snapshot.snapshot.incidents[0]!;
    assert.equal(incident.triage?.evidence.jobId, "bad");
    const assign = {
      action: "review" as const,
      decision: "assign" as const,
      id: incident.id,
      jobId: incident.lastJob,
      owner: "release",
      expectedOwner: null,
      expectedUpdatedAt: incident.updatedAt,
    };
    await assert.rejects(command({ ...assign, decision: "resolve" }), /fleet changed/);
    await command(assign);
    await assert.rejects(command({ ...assign, owner: "qa" }), /fleet changed/);
    await complete("good", true);
    const current = await status();
    assert.equal(current.mode, "operator");
    const passing = current.snapshot.incidents[0]!;
    assert.equal(passing.state, "passing");
    assert.equal(passing.possibleFlake, true);
    assert.equal(passing.owner, "release");
    await command({
      ...assign,
      jobId: passing.lastJob,
      decision: "resolve",
      expectedOwner: passing.owner,
      expectedUpdatedAt: passing.updatedAt,
    });
    const resolved = await status();
    assert.equal(resolved.mode, "operator");
    assert.equal(resolved.snapshot.incidents[0]!.state, "resolved");
  },
);

test("an authenticated service administrator on loopback cannot inherit local fleet credentials", async (t) => {
  const env = {
    RELAY_AUTH_ORGANIZATION_ID: "local",
    RELAY_AUTH_PROJECT_IDS: "default",
    RELAY_AUTH_ROLE: "admin",
    RELAY_AUTH_SUBJECT: "service:test",
    RELAY_FLEET_OPERATOR: "/private/never-read/operator.json",
  };
  const saved = Object.keys(env).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of saved)
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
  });
  const credential = token();
  const relay = await startServer({ host: "127.0.0.1", port: 0, token: credential });
  t.after(() => relay.close());
  const client = new RelayClient({
    url: "http://127.0.0.1:" + relay.port,
    ...scope,
    actorKind: "agent",
    actorId: "service:test",
    auth: { type: "bearer", token: credential },
  });
  await assert.rejects(client.invoke("e2e.fleet.status", {}), /local Relay administrator/);
  await assert.rejects(
    client.invoke("e2e.fleet.command", {
      command: { action: "drain", worker: "west", expectedRevision: 0 },
    }),
    /local Relay administrator/,
  );
});
