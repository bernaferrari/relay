import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startLabBroker } from "./broker.js";
import { labStatus, readLabWorker, validateWorker, withLabPhones } from "./client.js";

const idle = { active: 0, queued: 0, pending: 0 };
const alias = "lab-north";
const neverEnter = async () => assert.fail("Unexpected entry");

async function fixture(t: TestContext) {
  let now = Date.now();
  const token = randomUUID();
  const secondToken = randomUUID();
  const backendToken = randomUUID();
  const receiverToken = randomUUID();
  const broker = await startLabBroker({
    host: "127.0.0.1",
    port: 0,
    database: ":memory:",
    workerTokens: [token, secondToken],
    backendToken,
    receivers: { [alias]: { token: receiverToken, appHash: "abcdef01234" } },
    now: () => now,
  });
  t.after(() => broker.close());
  const url = "http://127.0.0.1:" + broker.port;
  async function post(path: string, bearer: string, body: object) {
    const reply = await fetch(url + "/v1/" + path, {
      method: "POST",
      headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(reply.status, 200);
    return (await reply.json()) as { code: string; message: string; reservationId: string };
  }
  return {
    worker: { url, token },
    other: { url, token: secondToken },
    expire: () => {
      now += 46000;
    },
    async challenge(delivered = true) {
      await post("ready", receiverToken, { alias });
      const { reservationId } = await post("reservation", backendToken, { alias });
      const { code, message } = await post("challenge", backendToken, {
        alias,
        reservationId,
        requestId: randomUUID(),
      });
      if (delivered) await post("receipt", receiverToken, { alias, nonce: message.split(" ")[4] });
      return code;
    },
  };
}

test("worker configuration restricts remote transport, credentials and local file permissions", async (t) => {
  const token = randomUUID();
  for (const url of [
    "http://lab.test",
    "http://192.168.1.4",
    "http://127.0.0.1.example",
    "https://example.test/path",
    "https://user:pass@lab.test",
    "https://example.test?join",
    "https://example.test#test",
    "file:///tmp/fake",
  ]) {
    assert.throws(() => validateWorker({ url, token }), /HTTPS/);
  }
  for (const url of ["http://127.0.0.1:8787", "http://[::1]:8787", "https://lab.test"]) {
    assert.equal(validateWorker({ url: url + "/", token }).url, url);
  }
  const worker = { url: "https://lab.test", token };
  assert.throws(() => validateWorker({ ...worker, alias }), /URL and token/);
  assert.throws(() => validateWorker({ ...worker, queueTimeoutMs: 0 }), /queue timeout/);
  const dir = await mkdtemp(join(tmpdir(), "relay-worker-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, "worker.json");
  await writeFile(path, JSON.stringify(worker), { mode: 0o600 });
  assert.equal((await readLabWorker(path)).url, worker.url);
  await symlink(path, path + ".link");
  await assert.rejects(readLabWorker(path + ".link"));
  await chmod(path, 0o644);
  await assert.rejects(readLabWorker(path), /private configuration/);
  await chmod(path, 0o600);
  await writeFile(path, token);
  await assert.rejects(readLabWorker(path), /Invalid QA lab configuration JSON/);
});

test("aborting a queued worker immediately withdraws only its own request", async (t) => {
  const { worker, other } = await fixture(t);
  await withLabPhones(
    [alias],
    async (held) => {
      const controller = new AbortController();
      let waits = 0;
      await assert.rejects(
        withLabPhones([alias], neverEnter, {
          worker: other,
          signal: controller.signal,
          onWait() {
            waits++;
            controller.abort(Error("cancel queued test"));
          },
        }),
        /cancel queued test/,
      );
      assert.equal(waits, 1);
      held.assertActive();
      assert.deepEqual(await labStatus(worker), { ...idle, active: 1 });
    },
    { worker },
  );
  assert.deepEqual(await labStatus(other), idle);
});

test("late callers and concurrent entry attempts cannot reuse the same reservation", async (t) => {
  const { worker, challenge } = await fixture(t);
  let entries = 0;
  const closed = await withLabPhones(
    [alias, alias],
    async (lease) => {
      await assert.rejects(lease.enter("other", neverEnter), /not reserved/);
      const expected = await challenge();
      const first = lease.enter(alias, async (code) => {
        entries++;
        assert.ok(code === expected);
      });
      await Promise.all([
        first,
        assert.rejects(lease.enter(alias, neverEnter), /pending delivery/),
      ]);
      return lease;
    },
    { worker },
  );
  assert.equal(entries, 1);
  assert.throws(closed.assertActive, /closed/);
  await assert.rejects(closed.enter(alias, neverEnter), /closed/);
  assert.deepEqual(await labStatus(worker), idle);
});

test("a stale worker cannot consume a replacement worker's delivery", async (t) => {
  const { worker, other, challenge, expire } = await fixture(t);
  await assert.rejects(
    withLabPhones(
      [alias],
      async (stale) => {
        expire();
        await withLabPhones(
          [alias],
          async (live) => {
            const expected = await challenge();
            await assert.rejects(stale.enter(alias, neverEnter), /409/);
            await live.enter(alias, async (code) => assert.ok(code === expected));
          },
          { worker: other },
        );
        throw Error("stale worker stopped");
      },
      { worker },
    ),
    /stale worker stopped/,
  );
  assert.deepEqual(await labStatus(worker), idle);
});

test("delivery timeout and active cancellation release both pending challenges and reservations", async (t) => {
  const { worker, challenge } = await fixture(t);
  await assert.rejects(
    withLabPhones(
      [alias],
      async (lease) => {
        await challenge(false);
        await lease.enter(alias, neverEnter, 100);
      },
      { worker },
    ),
    /before the deadline/,
  );
  assert.deepEqual(await labStatus(worker), idle);
  const controller = new AbortController();
  await assert.rejects(
    withLabPhones(
      [alias],
      async (lease) => {
        await challenge();
        const pending = lease.enter(alias, neverEnter);
        controller.abort(Error("stop active test"));
        await pending;
      },
      { worker, signal: controller.signal },
    ),
    /stop active test/,
  );
  assert.deepEqual(await labStatus(worker), idle);
});

test("a failing driver cannot leak the synthetic value or its own diagnostics", async (t) => {
  const { worker, challenge } = await fixture(t);
  let entered = false;
  await assert.rejects(
    withLabPhones(
      [alias],
      async (lease) => {
        await challenge();
        await lease.enter(alias, async (code) => {
          entered = true;
          throw Error("sensitive driver error " + code + " " + worker.token);
        });
      },
      { worker },
    ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Could not enter/);
      assert.doesNotMatch(error.message, /driver error|\d{6}/);
      assert.equal(error.cause, undefined);
      return true;
    },
  );
  assert.ok(entered);
  assert.deepEqual(await labStatus(worker), idle);
});
