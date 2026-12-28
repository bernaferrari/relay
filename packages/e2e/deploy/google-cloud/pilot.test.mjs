import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import postgres from "postgres";

const cwd = fileURLToPath(new URL("../../", import.meta.url));
const env = { PATH: process.env.PATH, LC_ALL: "C" };
const run = promisify(execFile);
const node = (...args) => run(process.execPath, args, { cwd, env, timeout: 15000 });
const asset = (name) => readFile(new URL(name, import.meta.url), "utf8");
const unit = await asset("relay-host.service");
const origin = "https://relay.qa.example.test";
const check = ["--import", "tsx", "deploy/google-cloud/check.mjs"];
const secret = () => randomBytes(24).toString("hex");

function serviceArgs(directive, config) {
  const line = unit.split("\n").find((s) => s.startsWith(directive + "="));
  const [binary, ...args] = line.split(" ");
  assert.equal(binary, directive + "=/usr/bin/node");
  assert.equal(args.pop(), "/etc/relay-host/server.json");
  return [...args, config];
}

async function bundle(t) {
  const root = await mkdtemp(join(tmpdir(), "relay-cloud-pilot-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const db = join(root, "database.json");
  const password = secret();
  const postgres = "postgresql://relay_host:" + password + "@127.0.0.1:5433/relay?sslmode=disable";
  await writeFile(db, JSON.stringify({ postgres }), { mode: 0o600 });
  const dir = join(root, "config");
  await node(
    "--import",
    "tsx",
    "scripts/host.ts",
    "init",
    "--dir",
    dir,
    "--workers",
    "5",
    "--target",
    "macOS",
    "--url",
    origin,
    "--database",
    db,
  );
  const config = join(dir, "server.json");
  const settings = JSON.parse(await readFile(config, "utf8"));
  await node(...serviceArgs("ExecStartPre", config));
  await node(...check, "bundle", config, origin);
  return { root, dir, config, settings, password };
}

test("service refuses placeholder or compound proxy targets and keeps both ports private", async () => {
  const proxy = await asset("relay-cloud-sql.service");
  const ingress = await asset("relay-host.nginx.conf");
  assert.match(unit, /^WorkingDirectory=\/opt\/relay\/packages\/e2e$/m);
  assert.match(unit, /^User=relay-host$/m);
  assert.match(proxy, /^User=relay-proxy$/m);
  assert.match(
    proxy,
    /^ExecStart=.* --private-ip --address=127.0.0.1 --port=5433 --run-connection-test \$\{CLOUD_SQL_INSTANCE\}$/m,
  );
  assert.match(ingress, /listen 10\.18\.0\.5:443 ssl default_server;/);
  assert.match(ingress, /deny all;/);
  assert.match(ingress, /proxy_pass http:\/\/127\.0\.0\.1:8790;/);
  assert.match(ingress, /proxy_next_upstream off;/);
  const verify = (instance) =>
    run(process.execPath, check.slice(2).concat("proxy"), {
      cwd,
      env: { ...env, CLOUD_SQL_INSTANCE: instance },
    });
  const instance = "relay-lab:us-central1:relay";
  await verify(instance);
  for (const value of [
    "PROJECT_ID:REGION:INSTANCE",
    instance + "?address=0.0.0.0",
    instance + " --port=5555",
    "",
  ]) {
    await assert.rejects(verify(value), { code: 1 });
  }
});

test("preflight rejects public DB hops, mismatched roles, bad permissions and insecure origins without printing secrets", async (t) => {
  const { dir, config, settings, password } = await bundle(t);
  const reject = (promise) =>
    assert.rejects(promise, (error) => {
      assert.equal(error.code, 1);
      for (const value of [password, settings.operator, settings.viewer])
        assert.equal((error.stdout + error.stderr).includes(value), false);
      return true;
    });
  const verify = () => node(...check, "bundle", config, origin);
  await reject(node(...check, "bundle", config, "http://127.0.0.1:8790"));
  await reject(node(...check, "bundle", config, "https://other.example.test"));
  await chmod(config, 0o644);
  await reject(verify());
  await chmod(config, 0o600);
  await writeFile(join(dir, "mac-1.json"), await readFile(join(dir, "operator.json")));
  await reject(verify());
  const postgres = settings.storage.postgres;
  for (const invalid of [
    postgres.replace("127.0.0.1", "192.0.2.1"),
    postgres + "&host=invalid",
    postgres.replace(password, "REPLACE_ME"),
  ]) {
    await writeFile(config, JSON.stringify({ ...settings, storage: { postgres: invalid } }));
    await reject(node(...serviceArgs("ExecStartPre", config)));
  }
});

async function freePort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

test(
  "the deployed CLI serves the five-worker inventory with only the documented PostgreSQL grants",
  { timeout: 60000 },
  async (t) => {
    if (process.getuid?.() === 0) return t.skip("Run initdb as a non-root user.");
    for (const binary of ["initdb", "pg_ctl"]) {
      try {
        await run(binary, ["--version"], { env });
      } catch (error) {
        if (error.code === "ENOENT")
          return t.skip("Install PostgreSQL server tools for the live pilot.");
        throw error;
      }
    }
    const { root, config, settings, password } = await bundle(t);
    const port = await freePort();
    const data = join(root, "data");
    const pw = join(root, "admin.pw");
    const admin = secret();
    await writeFile(pw, admin + "\n", { mode: 0o600 });
    await run(
      "initdb",
      [
        "-D",
        data,
        "-U",
        "pilot",
        "--pwfile",
        pw,
        "--auth=scram-sha-256",
        "--encoding=UTF8",
        "--no-sync",
      ],
      { env },
    );
    await run(
      "pg_ctl",
      [
        "-D",
        data,
        "-w",
        "-t",
        "15",
        "-l",
        join(root, "postgres.log"),
        "-o",
        "-h 127.0.0.1 -k '' -p " + port,
        "start",
      ],
      { env },
    );
    try {
      const options = { host: "127.0.0.1", port, user: "pilot", password: admin, max: 1 };
      const setup = postgres({ ...options, database: "postgres" });
      try {
        await setup`CREATE DATABASE relay`;
        // Password is temporary random hex, never operator input.
        await setup.unsafe("CREATE ROLE relay_host LOGIN PASSWORD '" + password + "'");
      } finally {
        await setup.end();
      }
      const db = postgres({ ...options, database: "relay" });
      try {
        await db.unsafe(await asset("grants.sql")).simple();
      } finally {
        await db.end();
      }

      // The checked deployment config uses fixed ports. Use ephemeral loopback ports
      // in the pilot so it cannot contact an existing service on this machine.
      settings.port = await freePort();
      settings.storage.postgres = settings.storage.postgres.replace(":5433/", ":" + port + "/");
      await writeFile(config, JSON.stringify(settings));
      const server = spawn(process.execPath, serviceArgs("ExecStart", config), {
        cwd,
        env,
        stdio: ["ignore", "pipe", "inherit"],
        timeout: 20000,
        killSignal: "SIGKILL",
      });
      const closed = once(server, "close");
      try {
        const lines = createInterface({ input: server.stdout });
        const { value } = await lines[Symbol.asyncIterator]().next();
        const url = "http://127.0.0.1:" + settings.port;
        assert.equal(JSON.parse(value).url, url);
        assert.equal((await fetch(url + "/health")).status, 200);
        const request = (action, token) =>
          fetch(url + "/v1/" + action, {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
            body: JSON.stringify({ action }),
          });
        assert.equal((await request("status", secret())).status, 401);
        assert.equal((await request("events", settings.viewer)).status, 403);
        const result = await (await request("status", settings.viewer)).json();
        assert.equal(result.access, "viewer");
        assert.equal(result.workers.length, 5);
        assert.equal((await request("events", settings.operator)).status, 200);
      } finally {
        server.kill("SIGTERM");
        assert.deepEqual(await closed, [0, null]);
      }
    } finally {
      await run("pg_ctl", ["-D", data, "-w", "-t", "15", "-m", "fast", "stop"], { env });
    }
  },
);
