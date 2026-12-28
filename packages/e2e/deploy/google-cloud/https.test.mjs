import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import test from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const env = { PATH: process.env.PATH, LC_ALL: "C" };
const binary = process.env.RELAY_NGINX_BIN;
const loopback = "127.0.0.1";

async function certificates(cwd) {
  const openssl = (args) => run("openssl", args.split(" "), { cwd, env, timeout: 10000 });
  await openssl(
    "req -newkey rsa:2048 -nodes -x509 -days 1 -subj /CN=RelayTestCA -addext basicConstraints=critical,CA:TRUE -keyout ca.key -out ca.pem",
  );
  await openssl("req -newkey rsa:2048 -nodes -subj /CN=RelayTest -keyout key.pem -out server.csr");
  await writeFile(
    join(cwd, "leaf.ext"),
    "basicConstraints=critical,CA:FALSE\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n",
  );
  await openssl(
    "x509 -req -in server.csr -CA ca.pem -CAkey ca.key -CAcreateserial -days 1 -extfile leaf.ext -out fullchain.pem",
  );
  return readFile(join(cwd, "ca.pem"));
}

async function listen(server, port = 0) {
  server.listen(port, loopback);
  await once(server, "listening");
  return server.address().port;
}

async function probe(url, ca, action, token) {
  const headers = {};
  if (action) headers["content-type"] = "application/json";
  if (token) headers.authorization = "Bearer " + token;
  const path = action ? "/v1/" + action : "/health";
  const req = request(url + path, {
    ca,
    agent: false,
    method: action ? "POST" : "GET",
    headers,
    signal: AbortSignal.timeout(3000),
  });
  const response = once(req, "response");
  req.end(action ? JSON.stringify({ action }) : undefined);
  const [res] = await response;
  res.resume();
  await once(res, "end");
  return res.statusCode;
}

// Use a dedicated prefix and no daemon or master. All ports, keys, temporary
// files and the pid belong to this test. Never invoke nginx -s or systemctl.
test(
  "the private HTTPS template verifies Relay credentials and never retries an ambiguous POST",
  {
    skip: !binary && "Set RELAY_NGINX_BIN to an absolute path to opt into the local TLS test.",
    timeout: 60000,
  },
  async (t) => {
    assert.notEqual(process.getuid?.(), 0, "Run this smoke test as an unprivileged user.");
    assert.ok(isAbsolute(binary), "Use an absolute path to the NGINX executable.");
    const { initHost, readHostConfig } = await import("../../src/host-config.ts");
    const { openHostStorage } = await import("../../src/host-storage.ts");
    const { startCoordinator } = await import("../../src/host-http.ts");
    const cleanup = new AsyncDisposableStack();
    t.after(() => cleanup.disposeAsync());
    const cwd = await mkdtemp(join(tmpdir(), "relay-nginx-"));
    cleanup.defer(() => rm(cwd, { recursive: true, force: true }));
    const ca = await certificates(cwd);
    const reserved = createServer();
    const blocked = createServer();
    for (const server of [reserved, blocked])
      cleanup.defer(() => server.listening && server[Symbol.asyncDispose]());
    const port = await listen(reserved);
    const blockedPort = await listen(blocked);
    const url = "https://" + loopback + ":" + port;
    const dir = join(cwd, "fleet");
    await initHost({ dir, port: 8790, workers: 2, targets: ["macOS"], url });
    const config = await readHostConfig(join(dir, "server.json"));
    const db = await openHostStorage(config.storage);
    cleanup.defer(() => db.close());
    const coordinator = await startCoordinator({ ...config, port: 0 }, db);
    let serving = true;
    cleanup.defer(() => serving && coordinator.close());

    // A backup that can count unwanted retries makes proxy_next_upstream testable.
    let retries = 0;
    const backup = cleanup.use(
      createServer((_req, res) => {
        retries++;
        res.end();
      }),
    );
    const backupPort = await listen(backup);
    const template = await readFile(new URL("relay-host.nginx.conf", import.meta.url), "utf8");
    const site = template
      .replaceAll("relay.qa.example.test", loopback)
      .replaceAll("/etc/nginx/relay/", "")
      .replace("http://127.0.0.1:8790", "http://pilot");
    assert.match(site, /proxy_pass http:\/\/pilot;/);
    assert.match(site, /listen 10\.18\.0\.5:443 ssl default_server;/);
    const on = (n) => site.replace("10.18.0.5:443", loopback + ":" + n);
    await writeFile(
      join(cwd, "nginx.conf"),
      `
    daemon off;
    master_process off;
    pid nginx.pid;
    error_log stderr crit;
    events { worker_connections 64; }
    http {
      access_log off;
      client_body_temp_path body;
      proxy_temp_path proxy;
      fastcgi_temp_path fastcgi;
      scgi_temp_path scgi;
      uwsgi_temp_path uwsgi;
      upstream pilot {
        server 127.0.0.1:${coordinator.port} max_fails=0;
        server 127.0.0.1:${backupPort} backup;
      }
      ${on(port).replace("10.24.0.0/24", "127.0.0.1/32")}
      ${on(blockedPort)}
    }`,
    );
    const args = ["-p", cwd + "/", "-c", "nginx.conf", "-e", "stderr"];
    await run(binary, [...args, "-t"], { cwd, env, timeout: 5000 });
    await reserved[Symbol.asyncDispose]();
    await blocked[Symbol.asyncDispose]();
    const nginx = spawn(binary, args, {
      cwd,
      env,
      stdio: ["ignore", "ignore", "inherit"],
      timeout: 40000,
      killSignal: "SIGKILL",
    });
    const closed = once(nginx, "close");
    cleanup.defer(async () => {
      nginx.kill("SIGTERM");
      await closed;
    });
    for (let i = 0; ; i++) {
      try {
        assert.equal(await probe(url, ca), 200);
        break;
      } catch (error) {
        if (error.code !== "ECONNREFUSED" || i >= 50 || nginx.exitCode !== null) throw error;
        await sleep(50);
      }
    }
    await assert.rejects(probe(url, undefined), {
      code: /^(UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)$/,
    });
    assert.equal(await probe("https://" + loopback + ":" + blockedPort, ca), 403);
    assert.equal(await probe(url, ca, "status"), 401);
    assert.equal(await probe(url, ca, "events", config.viewer), 403);
    assert.equal(await probe(url, ca, "events", config.operator), 200);
    const { stdout } = await run(
      process.execPath,
      ["--import", "tsx", "scripts/host.ts", "status", "--config", join(dir, "viewer.json")],
      {
        cwd: fileURLToPath(new URL("../../", import.meta.url)),
        env: { ...env, NODE_EXTRA_CA_CERTS: join(cwd, "ca.pem") },
        timeout: 15000,
      },
    );
    const status = JSON.parse(stdout);
    assert.equal(status.access, "viewer");
    assert.equal(status.workers.length, 2);

    // Simulate a primary that accepted the whole request and lost its response.
    await coordinator.close();
    serving = false;
    let delivered = 0;
    const broken = cleanup.use(
      createServer((req, res) => {
        req.once("end", () => {
          delivered++;
          res.destroy();
        });
        req.resume();
      }),
    );
    await listen(broken, coordinator.port);
    assert.equal(await probe(url, ca, "status"), 502);
    assert.equal(delivered, 1);
    assert.equal(retries, 0);
  },
);
