import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { pack, readAssets } from "./pack.mjs";

const fixture = async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "relay-fleet-web-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test("Fleet packaging refuses development entrypoints, map files, secrets and symlinks", async (t) => {
  const root = await fixture(t);
  const dist = join(root, "dist-fleet");
  await mkdir(join(dist, "assets"), { recursive: true });
  await writeFile(join(dist, "fleet.html"), "<!doctype html>");
  await writeFile(join(dist, "assets", "main.js"), "'use strict';");
  assert.equal((await readAssets(dist)).size, 2);
  for (const file of [
    "index.html",
    "assets/bundle.js.map",
    "web.json",
    ".env",
    "assets/token.json",
  ]) {
    await writeFile(join(dist, file), "private");
    await assert.rejects(readAssets(dist), /Unexpected/);
    await rm(join(dist, file));
  }
  await writeFile(join(root, "operator.json"), "private");
  await symlink(join(root, "operator.json"), join(dist, "assets", "fake.js"));
  await assert.rejects(readAssets(dist), /Unexpected/);
});

test("configuration templates expose only the gateway and preserve browser origin and live updates", async () => {
  const load = (name) => readFile(new URL(name, import.meta.url), "utf8");
  const service = await load("relay-fleet-web.service");
  const nginx = await load("relay-fleet-web.nginx.conf");
  const dockerfile = await load("Dockerfile");
  assert.match(service, /^User=relay-web$/m);
  assert.match(service, /^ExecStart=.+--config \/etc\/relay-web\/web.json$/m);
  assert.doesNotMatch(service, /--host|--viewer|--operator|clientSecret/);
  for (const directive of [
    "proxy_pass http://127.0.0.1:8791",
    "proxy_set_header Host $http_host",
    "proxy_set_header Origin $http_origin",
    "proxy_cache off",
    "proxy_buffering off",
    "proxy_next_upstream off",
    "access_log off",
    "deny all",
  ])
    assert.ok(nginx.includes(directive + ";"), directive);
  assert.ok(Number(nginx.match(/proxy_read_timeout (\d+)s;/)?.[1]) > 30);
  assert.doesNotMatch(nginx, /127\.0\.0\.1:8790/);
  assert.match(dockerfile, /^USER 1000:1000$/m);
  assert.deepEqual(dockerfile.match(/^COPY .+$/gm), [
    "COPY fleet.mjs ./",
    "COPY dist-fleet/ ./dist-fleet/",
  ]);
  assert.match(dockerfile, /^ENTRYPOINT .+"--config","\/etc\/relay-web\/web.json"\]$/m);
});

test(
  "a portable release serves its own assets and reads coordinator status with Node alone",
  { timeout: 30000 },
  async (t) => {
    const root = await fixture(t);
    const release = join(root, "release");
    const credential = join(root, "viewer.json");
    const token = randomBytes(32).toString("base64url");
    let authorized = 0;
    const coordinator = createServer((req, res) => {
      if (
        req.url !== "/v1/status" ||
        req.method !== "POST" ||
        req.headers.authorization !== "Bearer " + token
      ) {
        res.writeHead(403).end();
        return;
      }
      authorized++;
      res.setHeader("Content-Type", "application/json");
      res.end(
        JSON.stringify({ access: "viewer", now: Date.now(), workers: [], jobs: [], incidents: [] }),
      );
    });
    coordinator.listen(0, "127.0.0.1");
    await once(coordinator, "listening");
    const address = coordinator.address();
    t.after(() => coordinator[Symbol.asyncDispose]());
    const url = "http://127.0.0.1:" + address.port;
    await writeFile(credential, JSON.stringify({ url, token }), { mode: 0o600 });
    await pack(release);
    await assert.rejects(pack(release), { code: "EEXIST" });
    const sums = (await readFile(join(release, "SHA256SUMS"), "utf8")).trim().split("\n");
    for (const line of sums) {
      const [digest, name] = line.split("  ");
      const bytes = await readFile(join(release, name));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), digest);
      assert.equal(bytes.includes(token), false);
    }
    const child = spawn(
      process.execPath,
      [join(release, "fleet.mjs"), "--viewer", credential, "--port", "0"],
      {
        cwd: root,
        env: { HOME: root, TMPDIR: root, NODE_ENV: "production" },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const closed = once(child, "close");
    t.after(async () => {
      if (child.exitCode === null && !child.signalCode) child.kill("SIGTERM");
      const force = setTimeout(() => child.kill("SIGKILL"), 3000);
      try {
        await closed;
      } finally {
        clearTimeout(force);
      }
    });
    let logs = "";
    for (const stream of [child.stdout, child.stderr])
      stream.on("data", (chunk) => (logs += chunk));
    const deadline = Date.now() + 10000;
    while (!logs.includes("http://127.0.0.1:") && child.exitCode === null && Date.now() < deadline)
      await sleep(30);
    const base = logs.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0];
    assert.ok(base, "Portable gateway failed to start. " + logs.replaceAll(token, "[private]"));
    const html = await fetch(base);
    assert.equal(html.status, 200);
    const assetPaths = [...(await html.text()).matchAll(/(?:href|src)="(\/assets\/[^"]+)"/g)].map(
      (m) => m[1],
    );
    assert.ok(assetPaths.some((p) => p.endsWith(".js")));
    for (const path of assetPaths) {
      const response = await fetch(base + path);
      assert.equal(response.status, 200);
      assert.deepEqual(
        Buffer.from(await response.arrayBuffer()),
        await readFile(join(release, "dist-fleet", path)),
      );
    }
    const session = await fetch(base + "/api/session");
    assert.equal(session.status, 200);
    const data = await session.json();
    assert.equal(data.local, true);
    assert.equal(data.user.role, "viewer");
    const cookie = session.headers
      .getSetCookie()
      .map((c) => c.split(";")[0])
      .join("; ");
    const response = await fetch(base + "/api/status", { headers: { cookie } });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.mode, "viewer");
    assert.equal(authorized > 0, true);
    for (const content of [logs, JSON.stringify(data), JSON.stringify(result)]) {
      assert.equal(content.includes(token), false);
      assert.equal(content.includes(url), false);
    }
  },
);
