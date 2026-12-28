import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { readLabWorker, withLabPhones } from "./client.js";

const entry = ["--import", "tsx", fileURLToPath(new URL("./cli.ts", import.meta.url))];
const cli = (...args: string[]) =>
  promisify(execFile)(process.execPath, [...entry, ...args], { timeout: 15000 });

async function loopbackPort() {
  const socket = createServer();
  socket.listen(0, "127.0.0.1");
  await once(socket, "listening");
  const address = socket.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>((resolve, reject) =>
    socket.close((error) => (error ? reject(error) : resolve())),
  );
  return address.port;
}

test(
  "init creates private role-specific files, refuses replacement and supports live status across workers",
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), "relay-lab-cli-"));
    const lab = join(dir, "settings");
    const workerPath = join(lab, "worker-1.json");
    const peerPath = join(lab, "worker-2.json");
    const settingsPath = join(lab, "broker.json");
    const port = await loopbackPort();
    const init = [
      "init",
      "--dir",
      lab,
      "--workers",
      "2",
      "--alias",
      "lab-east",
      "--alias",
      "lab-west",
      "--port",
      String(port),
      "--app-hash",
      "abcDEF01234",
    ];
    try {
      const result = await cli(...init);
      assert.equal((await stat(lab)).mode & 0o777, 0o700);
      const files = (await readdir(lab)).sort();
      assert.deepEqual(files, [
        "backend.json",
        "broker.json",
        "receiver-lab-east.json",
        "receiver-lab-west.json",
        "worker-1.json",
        "worker-2.json",
      ]);
      const tokens = new Set<string>();
      for (const name of files) {
        const path = join(lab, name);
        assert.equal((await stat(path)).mode & 0o777, 0o600);
        if (name === "broker.json") continue;
        const body = JSON.parse(await readFile(path, "utf8"));
        const receiver = name.startsWith("receiver-");
        assert.deepEqual(
          Object.keys(body).sort(),
          receiver ? ["alias", "token", "url"] : ["token", "url"],
        );
        if (receiver) assert.equal(name, "receiver-" + body.alias + ".json");
        assert.equal(body.url, "http://127.0.0.1:" + port);
        assert.ok(typeof body.token === "string" && body.token.length >= 32);
        assert.ok(!(result.stdout + result.stderr).includes(body.token));
        tokens.add(body.token);
      }
      assert.equal(tokens.size, 5);
      const original = await readFile(settingsPath, "utf8");
      await assert.rejects(cli(...init), /already exists/);
      assert.ok((await readFile(settingsPath, "utf8")) === original);
      const broker = spawn(process.execPath, [...entry, "serve", "--config", settingsPath], {
        stdio: ["ignore", "pipe", "pipe"],
        signal: t.signal,
      });
      const closed = once(broker, "close");
      try {
        const [line] = await Promise.race([
          once(broker.stdout, "data", { signal: AbortSignal.timeout(10000) }),
          closed.then(() => assert.fail("CLI exited before listening")),
        ]);
        assert.match(String(line), /listening on http:\/\/127\.0\.0\.1:/);
        const status = async () => JSON.parse((await cli("status", "--worker", peerPath)).stdout);
        const worker = await readLabWorker(workerPath);
        await withLabPhones(
          ["lab-west", "lab-east"],
          async () => {
            assert.deepEqual(await status(), { active: 1, queued: 0, pending: 0 });
            const phones = await cli("status", "--worker", peerPath, "--phones");
            assert.deepEqual(
              JSON.parse(phones.stdout),
              ["lab-east", "lab-west"].map((alias) => ({
                alias,
                ready: false,
                busy: true,
                queued: 0,
              })),
            );
          },
          { worker },
        );
        assert.deepEqual(await status(), { active: 0, queued: 0, pending: 0 });
        assert.equal((await stat(join(lab, "lab.sqlite"))).mode & 0o777, 0o600);
      } finally {
        broker.kill("SIGTERM");
        const [exitCode, signal] = await closed;
        assert.equal(signal, null);
        assert.equal(exitCode, 0);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  },
);

test("invalid inventory and non-loopback HTTP fail before any secret file is created", async () => {
  const dir = await mkdtemp(join(tmpdir(), "relay-lab-invalid-"));
  try {
    const init = [
      "init",
      "--dir",
      join(dir, "lab"),
      "--alias",
      "lab-west",
      "--app-hash",
      "abcDEF01234",
    ];
    await assert.rejects(cli(...init, "--alias", "lab-west"), /distinct/);
    await assert.rejects(cli(...init, "--url", "http://lab.example.test"), /HTTPS/);
    assert.deepEqual(await readdir(dir), []);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
