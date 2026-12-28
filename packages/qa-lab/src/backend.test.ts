import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createLabBackend, readLabBackend } from "./backend.js";
import { startLabBroker } from "./broker.js";
import { labStatus, post, withLabPhones } from "./client.js";
import { labMessage } from "./envelope.js";

const alias = "lab-west";
const appHash = "abcdef01234";
const request = () => ({ alias, requestId: randomUUID(), reservationId: randomUUID() });

test("a delayed staging job cannot issue a challenge for the next owner of the phone", async (t) => {
  const backendToken = randomUUID();
  const receiverToken = randomUUID();
  const first = randomUUID();
  const second = randomUUID();
  const broker = await startLabBroker({
    host: "127.0.0.1",
    port: 0,
    database: ":memory:",
    backendToken,
    workerTokens: [first, second],
    receivers: { [alias]: { token: receiverToken, appHash } },
  });
  t.after(() => broker.close());
  const url = "http://127.0.0.1:" + broker.port;
  const dir = await mkdtemp(join(tmpdir(), "relay-lab-backend-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "backend.json");
  await writeFile(path, JSON.stringify({ url, token: backendToken }), { mode: 0o600 });
  const backend = createLabBackend(await readLabBackend(path));
  const worker = { url, token: second };
  await assert.rejects(backend.reservation(alias), /409/);
  const prior = await withLabPhones([alias], () => backend.reservation(alias), {
    worker: { url, token: first },
  });
  await withLabPhones(
    [alias],
    async (lease) => {
      await assert.rejects(createLabBackend(worker).reservation(alias), /403/);
      const reservationId = await backend.reservation(alias);
      assert.notEqual(prior, reservationId);
      assert.equal(lease.reservationId, reservationId);
      assert.equal(await backend.reservation(alias), reservationId);
      await assert.rejects(backend.challenge({ ...request(), reservationId }), /409/);
      const phone = { url, token: receiverToken };
      assert.equal((await post(phone, "ready", { alias })).status, 200);
      await assert.rejects(backend.challenge({ ...request(), reservationId: prior }), /409/);
      assert.deepEqual(await labStatus(worker), { active: 1, queued: 0, pending: 0 });
      const current = { ...request(), reservationId };
      const { message, code, expiresAt } = await backend.challenge(current);
      assert.ok(expiresAt > Date.now());
      const nonce = message.split(" ")[4]!;
      assert.ok(message === labMessage(alias, nonce, code, appHash));
      assert.equal((await post(phone, "receipt", { alias, nonce })).status, 200);
      let entered = false;
      await lease.enter(
        alias,
        async (value) => {
          entered = value === code;
        },
        2000,
      );
      assert.ok(entered);
      await assert.rejects(backend.challenge(current), /409/);
    },
    { worker },
  );
  assert.deepEqual(await labStatus(worker), { active: 0, queued: 0, pending: 0 });
});

test("the staging adapter accepts only backend settings and public identifiers", async () => {
  const config = { url: "http://127.0.0.1:1", token: randomUUID() };
  const extra = { ...config, queueTimeoutMs: 1000 };
  assert.throws(() => createLabBackend(extra), /backend URL/);
  assert.throws(() => createLabBackend({ ...config, url: "http://example.test" }), /HTTPS/);
  const staging = createLabBackend(config);
  await assert.rejects(staging.reservation("555555"), /alias/);
  for (const extra of [{ message: "arbitrary" }, { code: "123456" }, { phone: "+123456" }]) {
    await assert.rejects(staging.challenge({ ...request(), ...extra }), /reservation ID/);
  }
  for (const invalid of [{ reservationId: "" }, { alias: "555555" }, { requestId: "not-a-uuid" }]) {
    await assert.rejects(
      staging.challenge({ ...request(), ...invalid }),
      /Invalid QA lab challenge request/,
    );
  }
});

test("malformed replies, substituted aliases, mismatched fixtures and stale envelopes fail closed", async (t) => {
  let body: object = { reservationId: "invalid" };
  const server = createServer((req, res) => {
    req.resume();
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(
    () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  );
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const backend = createLabBackend({
    url: "http://127.0.0.1:" + address.port,
    token: randomUUID(),
  });
  await assert.rejects(backend.reservation(alias), /Invalid QA lab reservation/);
  const message = labMessage(alias, "a".repeat(32), "123456", appHash);
  const sample = { code: "123456", message, expiresAt: Date.now() + 120000 };
  for (const mutation of [
    { code: "654321" },
    { message: labMessage("lab-east", "a".repeat(32), "123456", appHash) },
    { message: message.replace("123456", "654321"), code: "654321" },
    { message: message + "\nextra" },
    { message: "test only" },
    { expiresAt: Date.now() - 1000 },
    { expiresAt: Date.now() + 3600000 },
    { extra: true },
  ]) {
    body = { ...sample, ...mutation };
    await assert.rejects(backend.challenge(request()), {
      message: "Invalid or expired QA lab challenge.",
    });
  }
});
