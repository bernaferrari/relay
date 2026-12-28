import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import {
  fingerprint,
  rehearsalTarget,
  runnerVersion,
  sha,
  type FleetPlan,
} from "../src/fleet-plan.js";
import { hostClient, startCoordinator, type HostRequest } from "../src/host-http.js";
import { initHost, readHostConfig } from "../src/host-config.js";
import { HostError, type HostClaim } from "../src/host-model.js";
import { windowId } from "../src/host-schedule.js";
import { openHostStorage } from "../src/host-storage.js";
import { options, verify, publish } from "./host-ci.js";

const fixture = async (t: TestContext) => {
  const root = await mkdtemp(join(tmpdir(), "relay-ops-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
};
const web = "https://qa.example.test";
const digest = sha("plan");

test("reject extra switches, identity injection and unpinned release jobs", () => {
  const gate = ["gate", "--config", "private", "--job", "manual", "--out", "new"];
  assert.throws(() => options(gate));
  gate.push("--digest", digest);
  for (const args of [
    ["--job", "other"],
    ["--suite", "suite.json"],
    ["--web", "https://user@qa.example.test"],
    ["--web", "http://host"],
    ["--web", web + "/path"],
    ["--wait-minutes", "241"],
  ])
    assert.throws(() => options([...gate, ...args]));
  assert.throws(() => options(gate.map((v) => (v === "manual" ? "a\n::error::injected" : v))));
  assert.equal(options(gate).check.id, "manual");
});

async function execute(args: string[], extra: NodeJS.ProcessEnv = {}) {
  const child = spawn(
    process.execPath,
    ["--import", import.meta.resolve("tsx"), join(import.meta.dirname, "host-ci.ts"), ...args],
    {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...extra },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let log = "";
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (bytes) => {
      log += bytes.toString();
    });
  const [code] = await once(child, "close");
  return { code, log };
}

test("a real CI job verifies the reviewed digest, rechecks report bytes, and only publishes counts", async (t) => {
  const root = await fixture(t);
  const dir = join(root, "credentials");
  const pins = { target: "macOS", artifactDigest: sha("build"), projectDigest: sha("project") };
  await initHost({ dir, workers: 1, targets: [pins.target], port: 8790 });
  const settings = await readHostConfig(join(dir, "server.json"));
  const db = await openHostStorage(settings.storage);
  t.after(() => db.close());
  const server = await startCoordinator({ ...settings, port: 0 }, db);
  t.after(() => server.close());
  const url = "http://127.0.0.1:" + server.port;
  const operator = hostClient({ url, token: settings.operator });
  const worker = hostClient({ url, token: settings.workers[0]!.token });
  const config = join(root, "operator.json");
  await writeFile(config, JSON.stringify({ url, token: settings.operator }), { mode: 0o600 });
  const createdAt = Date.now() - 100;
  const plan: FleetPlan = {
    ...pins,
    version: 1,
    runner: runnerVersion,
    machines: 1,
    createdAt,
    deadline: createdAt + 300000,
    inventoryDigest: sha("inventory"),
    shards: [{ index: 1, ids: ["case"], estimateMs: 10 }],
  };
  const jobId = "signed-off",
    planDigest = fingerprint(plan);
  await operator({ action: "submit", jobId, plan, digest: planDigest });
  const out = join(root, "evidence");
  const args = [
    "gate",
    "--job",
    jobId,
    "--config",
    config,
    "--out",
    out,
    "--digest",
    planDigest,
    "--web",
    web,
  ];
  assert.equal((await verify(operator, options(args).check)).status, "incomplete");
  await assert.rejects(
    verify(async <T>(request: HostRequest) => {
      const reply = await operator<{ jobs: { target: string }[] }>(request);
      reply.jobs[0]!.target = rehearsalTarget;
      return reply as T;
    }, options(args).check),
  );
  await assert.rejects(
    verify(operator, options(args.map((a) => (a === planDigest ? digest : a))).check),
  );
  await assert.rejects(stat(out), { code: "ENOENT" });
  const session = randomUUID();
  const { claim } = await worker<{ claim: HostClaim }>({ action: "poll", session, pins });
  const ticket = { session, jobId, index: 1, lease: claim.lease };
  await worker({ action: "begin", ...ticket });
  const startedAt = Date.now();
  const privateTitle = "a-private-test-name";
  const report = Buffer.from(
    JSON.stringify({
      schemaVersion: "report-1",
      run: {
        id: randomUUID(),
        runner: { name: "e2e", version: runnerVersion },
        startedAt: new Date(startedAt).toISOString(),
        finishedAt: new Date(startedAt).toISOString(),
        status: "passed",
        exitCode: 0,
        targets: [{ id: pins.target }],
        shard: { index: 1, total: 1 },
        errors: [],
        results: [
          {
            kind: "test",
            id: "case",
            targetId: pins.target,
            file: "secret.e2e.ts",
            titlePath: [privateTitle],
            selected: true,
            status: "passed",
            attempts: [
              {
                status: "passed",
                cleanup: "complete",
                steps: [],
                durationMs: 0,
                secondaryErrors: [],
              },
            ],
          },
        ],
      },
    }),
  );
  const receipt = {
    planDigest,
    sha256: sha(report),
    slot: claim.slot,
    artifactDirectory: ".relay/fleet-123456",
    exitCode: 0,
    startedAt,
    finishedAt: startedAt,
  };
  assert.deepEqual(
    await worker({ action: "finish", ...ticket, receipt, report: report.toString("base64") }),
    { state: "passed" },
  );
  const summary = join(root, "github-summary");
  await writeFile(summary, "");
  const { code, log } = await execute([...args, "--github", "--wait-minutes", "1"], {
    GITHUB_ACTIONS: "true",
    GITHUB_STEP_SUMMARY: summary,
  });
  assert.equal(code, 0, log);
  const notes = await readFile(summary, "utf8");
  assert.match(notes, /1 of 1 test reported/);
  assert.ok(notes.includes(web + "/fleet?view=runs&item=" + jobId));
  for (const secret of [settings.operator, privateTitle, "secret.e2e.ts", out])
    assert.ok(!(log + notes).includes(secret));
  assert.ok((await stat(join(out, "junit.xml"))).isFile());
  const mismatch = await execute(args.map((a) => (a === planDigest ? digest : a)));
  assert.equal(mismatch.code, 2);
  assert.ok(!mismatch.log.includes(settings.operator));
});

test("audit preserves stale gaps and rejects false green or malformed snapshots", async (t) => {
  const root = await fixture(t);
  const path = join(root, "suite.json");
  await writeFile(
    path,
    JSON.stringify({ version: 1, target: "macOS", minimumTests: 800, periodMinutes: 180 }),
  );
  const now = Date.UTC(2026, 0, 4, 0, 0),
    period = 3 * 3600000;
  const check = options([
    "audit",
    "--suite",
    path,
    "--config",
    "viewer",
    "--name",
    "smoke",
    "--windows",
    "2",
  ]).check;
  const job = (start: number) => ({
    id: windowId("smoke", start),
    schedule: { name: "smoke", start },
    digest,
    target: "macOS",
    createdAt: start,
    deadline: start + period,
    status: "passed",
    tests: 800,
    shards: [{ index: 1, state: "passed", updatedAt: start + 1, tests: 800 }],
  });
  const jobs = [job(now - period)];
  async function read<T>(req: HostRequest) {
    assert.equal(req.action, "status");
    const rows = req.jobId ? jobs.filter((j) => j.id === req.jobId) : jobs;
    if (req.jobId && !rows.length) throw new HostError("missing", 404);
    return { now, access: "viewer", jobs: rows, workers: [], incidents: [] } as T;
  }
  const incomplete = await verify(read, check);
  assert.equal(incomplete.status, "incomplete");
  assert.deepEqual(incomplete.windows, [
    { jobId: windowId("smoke", now - period), status: "passed", tests: 800 },
    { jobId: windowId("smoke", now - 2 * period), status: "missing", tests: 0 },
  ]);
  assert.match(incomplete.detail, /1 missing or incomplete/);
  jobs.push(job(now - 2 * period));
  assert.equal((await verify(read, check)).status, "passed");
  jobs[1]!.shards[0]!.state = "failed";
  await assert.rejects(verify(read, check));
  jobs[1]!.status = "failed";
  assert.equal((await verify(read, check)).status, "failed");
  jobs[1]!.status = "bad\n::warning::";
  await assert.rejects(verify(read, check));
});

test("only failures send bounded, nonredirecting notices to a private HTTPS webhook", async (t) => {
  const root = await fixture(t);
  const path = join(root, "notify.json");
  const args = options([
    "audit",
    "--config",
    "private",
    "--suite",
    "suite",
    "--name",
    "smoke",
    "--web",
    web,
    "--notify",
    path,
  ]);
  const secret = "private-token";
  const url = "https://notifications.example.test/webhook?secret=hidden";
  const set = async (format: string, endpoint = url) =>
    writeFile(path, JSON.stringify({ format, url: endpoint, token: secret }), { mode: 0o600 });
  await set("json");
  const calls: RequestInit[] = [];
  const transport = async (input: URL | RequestInfo, init?: RequestInit) => {
    assert.ok(input instanceof URL);
    assert.equal(input.href, url);
    calls.push(init!);
    return new Response("do not forward");
  };
  assert.equal(
    (await publish(args, { status: "passed", detail: "green" }, transport)).notification,
    "off",
  );
  assert.equal(calls.length, 0);
  const result = {
    status: "failed" as const,
    detail: "Inspect the failing window.",
    focus: "alpha",
  };
  const output = await publish(args, result, transport);
  assert.equal(output.notification, "sent");
  assert.equal(output.code, 1);
  assert.equal(calls[0]?.redirect, "error");
  assert.ok(calls[0]?.signal);
  assert.equal(new Headers(calls[0]?.headers).get("authorization"), "Bearer " + secret);
  function sentBody(index: number) {
    const body = calls[index]?.body;
    assert.ok(typeof body === "string");
    return body;
  }
  for (const val of [sentBody(0), JSON.stringify(output)])
    for (const bad of [secret, "hidden", "do not forward"]) assert.ok(!val.includes(bad));
  await set("text");
  assert.equal((await publish(args, result, transport)).code, 1);
  assert.ok(JSON.parse(sentBody(1)).text.includes("alpha"));
  assert.equal(
    new Headers(calls[0]?.headers).get("idempotency-key"),
    new Headers(calls[1]?.headers).get("idempotency-key"),
  );
  assert.equal(
    (await publish(args, result, async () => new Response("unavailable", { status: 503 }))).code,
    2,
  );
  await set("text", "http://example.test/");
  assert.equal((await publish(args, result, transport)).notification, "failed");
  assert.equal(calls.length, 2);
});

test("interrupting an endurance run records a nonpassing checkpoint and cleans local state", async (t) => {
  const root = await fixture(t);
  const out = join(root, "run");
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      join(import.meta.dirname, "host-soak.ts"),
      "--hours",
      "24",
      "--out",
      out,
    ],
    { env: { PATH: process.env.PATH, HOME: root, TMPDIR: root }, stdio: "ignore" },
  );
  const closed = once(child, "close");
  try {
    const deadline = Date.now() + 30000;
    while (!(await stat(join(out, "status.json")).catch(() => false))) {
      assert.ok(child.exitCode === null && Date.now() < deadline);
      await sleep(30);
    }
    child.kill("SIGTERM");
    const [code] = await closed;
    assert.equal(code, 130);
    const checkpoint = JSON.parse(await readFile(join(out, "status.json"), "utf8"));
    assert.equal(checkpoint.state, "cancelled");
    assert.equal(checkpoint.completed, 0);
    assert.equal((await stat(out)).mode & 0o077, 0);
    assert.ok(!(await readdir(root)).some((name) => name.startsWith("relay-soak-")));
  } finally {
    if (child.exitCode === null && !child.signalCode) child.kill("SIGKILL");
    await closed;
  }
});
