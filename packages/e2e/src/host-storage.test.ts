import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { test, type TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { fingerprint, runnerVersion, sha, type FleetPlan } from "./fleet-plan.js";
import { hostClient } from "./host-http.js";
import { HostError, type HostClaim, type HostSnapshot } from "./host-model.js";
import { openHostStorage, type HostStorageConfig, type HostTransaction } from "./host-storage.js";

const execute = promisify(execFile);

async function directory(t: TestContext) {
  const path = await mkdtemp(join(tmpdir(), "relay-host-store-"));
  t.after(() => rm(path, { force: true, recursive: true }));
  return path;
}

async function journal(config: HostStorageConfig) {
  const [a, b] = await Promise.all([openHostStorage(config), openHostStorage(config)]);
  const initial = Date.now();
  let saved: HostTransaction | undefined;
  try {
    await a.transaction(async (tx) => {
      saved = tx;
      const now = await tx.now();
      assert.ok(Number.isSafeInteger(now) && now >= initial - 2 && now <= Date.now() + 2);
      assert.deepEqual(await tx.keys(""), []);
      await tx.put("message:01", "\uFEFFread 🧪\u0000\n中文");
      await tx.put("empty", "");
      await tx.put("test_%:2", "two");
      await tx.put("test_%:10", "ten");
      await tx.put("testXX:3", "other");
      assert.deepEqual(await tx.keys("test_%:"), ["test_%:10", "test_%:2"]);
      await tx.remove("test_%:2");
      await tx.remove("missing");
      await tx.put("counter", "0");
    });
    assert.ok(saved);
    await assert.rejects(saved.put("unexpected", "write"), /transaction has ended/);
    await assert.rejects(
      a.transaction(async (tx) => {
        await tx.put("rolled", "partial update");
        await tx.remove("counter");
        throw Error("domain conflict");
      }),
      /domain conflict/,
    );
    await b.transaction(async (tx) => {
      assert.equal(await tx.get("rolled"), undefined);
      assert.equal(await tx.get("counter"), "0");
      assert.equal(await tx.get("message:01"), "\uFEFFread 🧪\u0000\n中文");
      assert.equal(await tx.get("empty"), "");
    });
    await Promise.all(
      Array.from({ length: 16 }, (_, i) =>
        (i % 2 ? a : b).transaction(async (tx) => {
          const n = Number(await tx.get("counter"));
          await sleep(2);
          await tx.put("counter", String(n + 1));
        }),
      ),
    );
    await a.transaction(async (tx) => {
      assert.equal(await tx.get("counter"), "16");
      assert.deepEqual(await tx.keys(""), [
        "counter",
        "empty",
        "message:01",
        "testXX:3",
        "test_%:10",
      ]);
      await assert.rejects(tx.put("bad:key\n", ""), /record key/);
      await assert.rejects(tx.put("", ""), /record key/);
      await assert.rejects(tx.put("valid", "\ud800"), /UTF-8/);
    });
    const writing = b.transaction(async (tx) => {
      await sleep(2);
      await tx.put("last", "drained");
    });
    await Promise.all([writing, b.close(), b.close()]);
    await assert.rejects(
      b.transaction((tx) => tx.get("last")),
      /closed/,
    );
    assert.equal(await a.transaction((tx) => tx.get("last")), "drained");
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
  const reopened = await openHostStorage(config);
  try {
    assert.equal(await reopened.transaction((tx) => tx.get("counter")), "16");
  } finally {
    await reopened.close();
  }
}

test("SQLite serializes two connections, rolls back, and drains before closing", async (t) => {
  const path = join(await directory(t), "host.sqlite");
  await journal({ sqlite: path });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
});

test("independent SQLite processes cannot lose increments and a crash rolls back an unfinished claim", async (t) => {
  const path = join(await directory(t), "workers.sqlite");
  const moduleUrl = new URL("./host-storage.ts", import.meta.url).href;
  const child = (mode: string) =>
    execute(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        "--input-type=module",
        "--eval",
        `
      const { openHostStorage } = await import(process.argv[1]);
      const store=await openHostStorage({sqlite:process.argv[2]});
      for(let i=0;i<6;i++)await store.transaction(async tx=>{
        const n=Number(await tx.get("counter")??"0");
        await new Promise(resolve=>setTimeout(resolve,3));
        await tx.put("counter",String(n+1));
        if(process.argv[3]==="crash") process.exit(17);
      });
      await store.close();
    `,
        moduleUrl,
        path,
        mode,
      ],
      { timeout: 30000 },
    );
  await Promise.all([child("count"), child("count")]);
  await assert.rejects(
    child("crash"),
    (error: unknown) => error instanceof Error && "code" in error && error.code === 17,
  );
  const reopened = await openHostStorage({ sqlite: path });
  try {
    assert.equal(await reopened.transaction((tx) => tx.get("counter")), "12");
  } finally {
    await reopened.close();
  }
});

test("an unrecognized schema, symlinked or shared journal is never adopted", async (t) => {
  const dir = await directory(t);
  const path = join(dir, "foreign.db");
  await writeFile(path, "", { mode: 0o600 });
  const raw = new DatabaseSync(path);
  raw.exec(
    "CREATE TABLE relay_host_version(id INTEGER,version INTEGER); INSERT INTO relay_host_version VALUES(1,2); CREATE TABLE relay_host_records(key TEXT,value BLOB)",
  );
  raw.close();
  await assert.rejects(openHostStorage({ sqlite: path }), /schema/);
  await symlink(path, path + ".link");
  await assert.rejects(openHostStorage({ sqlite: path + ".link" }), /private coordinator/);
  await chmod(path, 0o644);
  await assert.rejects(openHostStorage({ sqlite: path }), /private coordinator/);
  await assert.rejects(
    openHostStorage({ sqlite: path, postgres: "invalid" } as HostStorageConfig),
    /exactly one/,
  );
});

test("backup is exclusive and restore rejects corruption atomically, then requires reconciliation", async (t) => {
  const dir = await directory(t);
  const snapshot = join(dir, "host.backup");
  const source = await openHostStorage({ sqlite: join(dir, "source.sqlite") });
  const destination = await openHostStorage({ sqlite: join(dir, "destination.sqlite") });
  try {
    const state = "fixture".repeat(200000);
    await source.transaction(async (tx) => {
      await tx.put("job:old", state);
      await tx.put("restored", "cleared");
    });
    await source.backup(snapshot);
    assert.equal((await stat(snapshot)).mode & 0o777, 0o600);
    await source.transaction((tx) => tx.put("job:old", "mutated after backup"));
    await assert.rejects(source.backup(snapshot), /EEXIST/);
    const original = await readFile(snapshot);
    const corrupt = Buffer.from(original);
    corrupt[100] ^= 1;
    const bad = join(dir, "bad");
    for (const bytes of [
      Buffer.alloc(0),
      original.subarray(0, -1),
      corrupt,
      Buffer.concat([original, Buffer.from("x")]),
    ]) {
      await writeFile(bad, bytes, { mode: 0o600 });
      await assert.rejects(destination.restore(bad));
      assert.deepEqual(await destination.transaction((tx) => tx.keys("")), []);
    }
    await symlink(snapshot, snapshot + ".link");
    await assert.rejects(destination.restore(snapshot + ".link"));
    await chmod(snapshot, 0o644);
    await assert.rejects(destination.restore(snapshot), /private/);
    await chmod(snapshot, 0o600);
    await destination.restore(snapshot);
    assert.equal(await destination.transaction((tx) => tx.get("restored")), "pending");
    assert.ok((await destination.transaction((tx) => tx.get("job:old"))) === state);
    await assert.rejects(destination.restore(snapshot), /empty/);
  } finally {
    await source.close();
    await destination.close();
  }
});

test("PostgreSQL rejects unsafe options without exposing the connection string", async () => {
  const secret = randomUUID();
  for (const url of [
    "invalid",
    "postgres://name:" + secret + "@example.invalid/db?sslmode=disable",
    "postgres://name:" + secret + "@127.0.0.1/db?host=example.invalid",
    "postgres://name:" + secret + "@127.0.0.1/db?sslrootcert=/no-such-file",
  ]) {
    await assert.rejects(
      openHostStorage({ postgres: url }),
      (error: unknown) =>
        error instanceof Error &&
        /verified TLS/.test(error.message) &&
        !error.message.includes(secret),
    );
  }
});

async function loopbackPort() {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

async function postgresCluster(
  t: TestContext,
  run: (dir: string, config: { postgres: string }) => Promise<void>,
) {
  if (process.getuid?.() === 0) return t.skip("initdb requires an unprivileged account.");
  try {
    await execute("pg_ctl", ["--version"]);
    await execute("initdb", ["--version"]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return t.skip("PostgreSQL server binaries unavailable");
    throw error;
  }
  const dir = await directory(t);
  const data = join(dir, "postgres");
  const secret = randomUUID();
  const passwordFile = join(dir, "pg.pass");
  await writeFile(passwordFile, secret + "\n", { mode: 0o600 });
  const port = await loopbackPort();
  const env = { PATH: process.env.PATH, LC_ALL: "C" };
  await execute(
    "initdb",
    [
      "-D",
      data,
      "-U",
      "relay_test",
      "--auth-local=trust",
      "--auth-host=scram-sha-256",
      "--pwfile",
      passwordFile,
      "--no-sync",
      "--encoding=UTF8",
    ],
    { env },
  );
  await execute(
    "pg_ctl",
    [
      "-D",
      data,
      "-l",
      join(dir, "pg.log"),
      "-w",
      "-t",
      "15",
      "-o",
      "-h 127.0.0.1 -k '' -p " + port,
      "start",
    ],
    { env },
  );
  const config = {
    postgres: "postgresql://relay_test:" + secret + "@127.0.0.1:" + port + "/postgres",
  };
  try {
    await run(dir, config);
  } finally {
    await execute("pg_ctl", ["-D", data, "-w", "-t", "15", "-m", "fast", "stop"], { env });
  }
}

test(
  "PostgreSQL serializes coordinators and exchanges snapshots in both directions",
  { timeout: 60000 },
  (t) =>
    postgresCluster(t, async (dir, config) => {
      const secret = new URL(config.postgres).password;
      // The temporary server has no TLS. A request for verified TLS must
      // fail rather than retrying in clear text, with no connection details.
      await assert.rejects(
        openHostStorage({ postgres: config.postgres + "?sslmode=verify-full" }),
        (error: unknown) =>
          error instanceof Error &&
          /PostgreSQL storage/.test(error.message) &&
          !error.message.includes(secret),
      );
      const seed = await openHostStorage({ sqlite: ":memory:" });
      const destination = await openHostStorage(config);
      try {
        const file = join(dir, "sqlite.snapshot");
        const payload = "x".repeat(1024 * 1024 + 3);
        await seed.transaction((tx) => tx.put("report", payload));
        await seed.backup(file);
        await writeFile(file + ".damaged", (await readFile(file)).subarray(0, -1), { mode: 0o600 });
        await assert.rejects(destination.restore(file + ".damaged"), /Truncated/);
        assert.deepEqual(await destination.transaction((tx) => tx.keys("")), []);
        await destination.restore(file);
        await destination.transaction(async (tx) => {
          assert.ok((await tx.get("report")) === payload);
          assert.equal(await tx.get("restored"), "pending");
          await tx.remove("report");
          await tx.remove("restored");
        });
      } finally {
        await seed.close();
        await destination.close();
      }
      await journal(config);
      const source = await openHostStorage(config);
      const copy = await openHostStorage({ sqlite: join(dir, "restored.sqlite") });
      try {
        const file = join(dir, "pg.snapshot");
        await source.backup(file);
        await copy.restore(file);
        assert.equal(await copy.transaction((tx) => tx.get("counter")), "16");
        assert.equal(
          await copy.transaction((tx) => tx.get("message:01")),
          "\uFEFFread 🧪\u0000\n中文",
        );
        assert.equal(await copy.transaction((tx) => tx.get("restored")), "pending");
      } finally {
        await copy.close();
        await source.close();
      }
    }),
);

// Run the actual CLI out of process so a hard crash cannot run its shutdown
// hooks. Arguments identify a private config file, never the credentials.
async function startServerProcess(config: string) {
  const child = spawn(
    process.execPath,
    [
      "--import",
      import.meta.resolve("tsx"),
      fileURLToPath(new URL("../scripts/host.ts", import.meta.url)),
      "serve",
      "--config",
      config,
    ],
    { stdio: ["ignore", "pipe", "inherit"], timeout: 30000, killSignal: "SIGKILL" },
  );
  const closed = once(child, "exit");
  async function kill() {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    const [, signal] = await closed;
    return signal;
  }
  try {
    const output = createInterface({ input: child.stdout });
    const [first] = await Promise.race([
      once(output, "line"),
      closed.then(() => {
        throw Error("Coordinator exited before listening.");
      }),
    ]);
    const { url } = JSON.parse(first);
    return { kill, client: (token: string) => hostClient({ url, token }) };
  } catch (error) {
    await kill();
    throw error;
  }
}

test(
  "PostgreSQL preserves launch and lease ownership across a coordinator process crash",
  { timeout: 60000 },
  (t) =>
    postgresCluster(t, async (dir, storage) => {
      const token = () => randomBytes(32).toString("base64url");
      const workers = ["east", "west"].map((id) => ({
        id,
        token: token(),
        targets: ["macOS"],
        resources: ["test-phone"],
      }));
      const operator = token();
      const config = join(dir, "server.json");
      await writeFile(
        config,
        JSON.stringify({ storage, port: 0, workers, operator, viewer: token() }),
        { mode: 0o600 },
      );
      const primary = await startServerProcess(config);
      let secondary: Awaited<ReturnType<typeof startServerProcess>> | undefined;
      try {
        secondary = await startServerProcess(config);
        const admin = secondary.client(operator);
        const pins = {
          target: "macOS",
          projectDigest: sha("project"),
          artifactDigest: sha("artifact"),
        };
        const createdAt = Date.now();
        const plan: FleetPlan = {
          version: 1,
          runner: runnerVersion,
          ...pins,
          inventoryDigest: sha("inventory"),
          machines: 2,
          createdAt,
          deadline: createdAt + 600000,
          shards: [
            { index: 1, ids: ["first"], estimateMs: 10 },
            { index: 2, ids: ["second"], estimateMs: 5 },
          ],
        };
        const jobId = "process-failover";
        const submit = { action: "submit" as const, jobId, plan, digest: fingerprint(plan) };
        const submitted = await Promise.all([primary.client(operator)(submit), admin(submit)]);
        assert.deepEqual(submitted[0], submitted[1]);
        const sessions = workers.map(() => randomUUID());
        const poll = (i: number) => ({ action: "poll" as const, pins, session: sessions[i] });
        const attempts = await Promise.all(
          [primary, secondary].map((server, i) =>
            server.client(workers[i].token)<{ state: string; claim?: HostClaim }>(poll(i)),
          ),
        );
        assert.deepEqual(attempts.map((x) => x.state).sort(), ["busy", "claimed"]);
        const who = attempts.findIndex((a) => a.claim);
        const claim = attempts[who].claim!;
        assert.equal(claim.index, 1);
        const ticket = { jobId, session: sessions[who], index: claim.index, lease: claim.lease };
        const begin = { action: "begin" as const, ...ticket };
        assert.deepEqual(await primary.client(workers[who].token)(begin), { state: "running" });
        assert.equal(await primary.kill(), "SIGKILL");

        // Both the worker and its competitor now reach only the surviving host.
        const owner = secondary.client(workers[who].token);
        const other = secondary.client(workers[1 - who].token);
        const conflict = (e: unknown) => e instanceof HostError && e.status === 409;
        const renew = { action: "renew" as const, ...ticket };
        assert.deepEqual(await owner(renew), { state: "running" });
        await assert.rejects(owner(begin), conflict);
        await assert.rejects(other(renew), conflict);
        await assert.rejects(owner({ ...renew, session: randomUUID() }), conflict);
        await assert.rejects(owner({ ...renew, lease: randomUUID() }), conflict);
        assert.deepEqual(await other(poll(1 - who)), { state: "busy" });
        const held = await admin<HostSnapshot>({ action: "status" });
        assert.equal(held.jobs.length, 1);
        assert.deepEqual(
          held.jobs[0].shards.map((s) => s.state),
          ["running", "queued"],
        );

        assert.deepEqual(await owner({ action: "abandon", ...ticket }), { state: "blocked" });
        assert.deepEqual(await other(poll(1 - who)), { state: "busy" });
        const release = {
          action: "acknowledge" as const,
          worker: workers[who].id,
          jobId,
          index: claim.index,
        };
        await assert.rejects(admin({ ...release, index: 2 }), conflict);
        await admin(release);
        const next = await other<{ claim: HostClaim }>(poll(1 - who));
        assert.equal(next.claim.index, 2);
        assert.notEqual(next.claim.lease, claim.lease);
        await assert.rejects(owner(renew), conflict);
        await assert.rejects(owner(begin), conflict);
        const snapshot = await admin<HostSnapshot>({ action: "status" });
        assert.deepEqual(
          snapshot.jobs[0].shards.map((s) => s.state),
          ["blocked", "reserved"],
        );
        assert.ok(snapshot.workers.find((w) => w.id === workers[who].id)?.draining);

        // An operator reaches each replica after failover. Both requests
        // must resolve to a single durable successor, even with distinct IDs.
        await admin({ action: "cancel", jobId, digest: submit.digest });
        const replacement = await startServerProcess(config);
        try {
          const [first, second] = await Promise.all(
            [admin, replacement.client(operator)].map((request) =>
              request<{ ok: true; jobId: string }>({
                action: "rerun",
                jobId,
                digest: submit.digest,
                requestId: randomUUID(),
              }),
            ),
          );
          assert.deepEqual(first, second);
          const jobs = (await admin<HostSnapshot>({ action: "status" })).jobs;
          assert.equal(jobs.length, 2);
          assert.equal(jobs.find((job) => job.id === jobId)?.rerunJobId, first.jobId);
          assert.equal(jobs.find((job) => job.id === first.jobId)?.rerunOf, jobId);
        } finally {
          await replacement.kill();
        }
      } finally {
        await Promise.all([primary.kill(), secondary?.kill()]);
      }
    }),
);
