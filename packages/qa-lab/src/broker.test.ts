import { labMessage } from "./envelope.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readdir, readFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { startLabBroker, type LabBrokerOptions } from "./broker.js";

const alice = "a".repeat(32);
const bob = "b".repeat(32);
const backend = "c".repeat(32);
const red = "d".repeat(32);
const blue = "e".repeat(32);
const green = "f".repeat(32);
const receiver = (token: string) => ({ token, appHash: "abcdefgh+/0" });
const config: LabBrokerOptions = {
  host: "127.0.0.1",
  port: 0,
  database: ":memory:",
  backendToken: backend,
  workerTokens: [alice, bob],
  receivers: { red: receiver(red), blue: receiver(blue), green: receiver(green) },
};
const request = (...aliases: string[]) => ({ requestId: randomUUID(), aliases });
const challenge = (alias = "red") => ({
  alias,
  requestId: randomUUID(),
  reservationId: randomUUID(),
});

async function lab(t: TestContext) {
  const directory = await mkdtemp(join(tmpdir(), "relay-lab-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  let clock = 1000000000000;
  const options = { ...config, database: join(directory, "lab.sqlite"), now: () => clock };
  let server = await startLabBroker(options);
  t.after(() => server.close());
  const url = () => "http://127.0.0.1:" + server.port;
  async function post(token: string, path: string, body: object, expected = 200) {
    const response = await fetch(url() + "/v1/" + path, {
      method: "POST",
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.has("access-control-allow-origin"), false);
    const data = (await response.json()) as Record<string, string>;
    assert.equal(
      response.status,
      expected,
      `${path} returned ${response.status}, expected ${expected}`,
    );
    if (expected >= 400) assert.deepEqual(Object.keys(data), ["error"]);
    return data;
  }
  async function issue(body = challenge()) {
    await post(red, "ready", { alias: body.alias });
    const { reservationId } = await post(backend, "reservation", { alias: body.alias });
    body.reservationId = reservationId as typeof body.reservationId;
    const result = await post(backend, "challenge", body);
    assert.match(result.code!, /^\d{6}$/);
    const nonce = result.message!.split(" ")[4]!;
    assert.match(nonce, /^[a-f0-9]{32}$/);
    assert.equal(result.message, labMessage(body.alias, nonce, result.code!, "abcdefgh+/0"));
    assert.equal(result.expiresAt, clock + 120000);
    return { code: result.code, receipt: { alias: body.alias, nonce } };
  }
  return {
    post,
    issue,
    url,
    directory,
    advance: (ms: number) => {
      clock += ms;
    },
    async restart() {
      await server.close();
      server = await startLabBroker(options);
    },
  };
}

test("overlapping phone sets queue atomically in arrival order and disjoint jobs can run", async (t) => {
  const { post } = await lab(t);
  const first = request("red");
  const second = request("red", "blue");
  const third = request("blue");
  const lease = await post(alice, "claim", first);
  assert.equal(lease.status, "held");
  assert.deepEqual(await post(alice, "claim", first), lease);
  await post(bob, "claim", first, 409);
  await post(alice, "claim", { ...first, aliases: ["blue"] }, 409);
  await post(bob, "claim", second, 202);
  await post(alice, "claim", third, 202);
  await post(alice, "claim", request("green"));
  assert.deepEqual(await post(bob, "status", {}), { active: 2, queued: 2, pending: 0 });
  await post(bob, "release", { leaseId: lease.leaseId }, 409);
  await post(bob, "renew", { leaseId: lease.leaseId }, 409);
  await post(alice, "cancel", { requestId: second.requestId }, 409);
  await post(alice, "release", { leaseId: lease.leaseId });
  await post(alice, "claim", third, 202);
  await post(bob, "claim", { ...second, aliases: ["blue", "red"] });
  await post(alice, "claim", third, 202);
  // Cancelling by request ID also releases a grant when the response was lost.
  await post(bob, "cancel", { requestId: second.requestId });
  await post(bob, "claim", second, 409);
  await post(alice, "claim", third);
});

test("expired and cancelled requests never revive, including out-of-order cancellation", async (t) => {
  const { post, advance } = await lab(t);
  const first = request("red");
  const held = await post(alice, "claim", first);
  const lease = { leaseId: held.leaseId };
  const late = request("red");
  await post(bob, "cancel", { requestId: late.requestId });
  await post(bob, "claim", late, 409);
  const waiting = request("red", "blue");
  await post(bob, "claim", waiting, 202);
  advance(14000);
  await post(bob, "claim", waiting, 202);
  advance(14000);
  const next = request("blue");
  await post(bob, "claim", next, 202);
  advance(1000);
  await post(bob, "claim", waiting, 409);
  await post(bob, "claim", next);
  await post(alice, "renew", lease);
  advance(44000);
  await post(bob, "claim", request("red"), 202);
  advance(1000);
  await post(alice, "renew", lease, 409);
  await post(alice, "claim", first, 409);
  await post(bob, "claim", request("red"), 202);
  advance(15000);
  await post(bob, "claim", request("red"));
});

test("only a matching receiver can unlock one delivery to the owning worker", async (t) => {
  const { post, issue, url } = await lab(t);
  const first = challenge();
  await post(backend, "challenge", first, 409);
  const { leaseId } = await post(alice, "claim", request("red"));
  const target = { leaseId, alias: "red" };
  const { code, receipt } = await issue(first);
  await post(backend, "challenge", challenge(), 409);
  assert.deepEqual(await post(alice, "consume", target, 202), { status: "waiting" });
  await post(blue, "receipt", receipt, 403);
  await post(red, "receipt", { ...receipt, nonce: "0".repeat(32) }, 409);
  await post(red, "receipt", { ...receipt, code }, 400);
  await post(alice, "consume", { ...target, alias: "blue" }, 409);
  assert.deepEqual(await post(red, "receipt", receipt), { ok: true });
  await post(red, "receipt", receipt, 409);
  await post(bob, "consume", target, 409);
  const responses = await Promise.all(
    [0, 1].map(async () => {
      const response = await fetch(url() + "/v1/consume", {
        method: "POST",
        body: JSON.stringify(target),
        headers: { authorization: "Bearer " + alice, "content-type": "application/json" },
      });
      return { status: response.status, data: await response.json() };
    }),
  );
  assert.deepEqual(
    responses.sort((a, b) => a.status - b.status),
    [
      { status: 200, data: { code } },
      { status: 202, data: { status: "waiting" } },
    ],
  );
  await post(red, "receipt", receipt, 409);
  await post(backend, "challenge", first, 409);
  const next = await issue();
  await post(red, "receipt", receipt, 409);
  await post(red, "receipt", next.receipt);
  assert.deepEqual(await post(alice, "consume", target), { code: next.code });
});

test("old receipts cannot enter a new lease, even when the owner stays the same", async (t) => {
  const { post, issue, advance } = await lab(t);
  const original = await post(alice, "claim", request("red"));
  const stale = await issue();
  await post(alice, "release", { leaseId: original.leaseId });
  const { leaseId } = await post(alice, "claim", request("red"));
  const fixture = await issue();
  await post(red, "receipt", stale.receipt, 409);
  await post(red, "receipt", fixture.receipt);
  for (let i = 0; i < 4; i++) {
    advance(30000);
    await post(alice, "renew", { leaseId });
  }
  await post(alice, "consume", { leaseId, alias: "red" }, 202);
  await post(red, "receipt", fixture.receipt, 409);
  await issue();
});

test("restarting preserves ownership, waiters and replay guards, discarding secrets", async (t) => {
  const { post, issue, directory, restart } = await lab(t);
  const job = request("red");
  const waiting = request("red");
  const { leaseId } = await post(alice, "claim", job);
  await post(bob, "claim", waiting, 202);
  const body = challenge();
  const { receipt } = await issue(body);
  await post(red, "receipt", receipt);
  for (const file of await readdir(directory)) {
    const data = await readFile(join(directory, file));
    for (const secret of [alice, bob, backend, red, blue, green, receipt.nonce])
      assert.equal(data.includes(secret), false);
  }
  await restart();
  assert.deepEqual(await post(alice, "status", {}), { active: 1, queued: 1, pending: 1 });
  await post(bob, "claim", waiting, 202);
  await post(alice, "renew", { leaseId });
  const failure = await post(alice, "consume", { leaseId, alias: "red" }, 409);
  assert.equal(failure.error, "challenge_interrupted");
  await post(red, "receipt", receipt, 409);
  await post(alice, "release", { leaseId });
  await post(bob, "claim", waiting);
  await post(backend, "challenge", body, 409);
  await post(alice, "claim", job, 409);
  await issue();
});

test("HTTP controls reject wrong roles, arbitrary fixtures and unbounded input", async (t) => {
  const { post, url } = await lab(t);
  const health = await fetch(url() + "/health");
  assert.deepEqual(await health.json(), { ok: true });
  await post("x".repeat(32), "status", {}, 401);
  await post(backend, "status", {}, 403);
  await post(alice, "challenge", challenge(), 403);
  await post(backend, "challenge", { ...challenge(), code: "123456" }, 400);
  await post(red, "consume", {}, 403);
  await post(alice, "receipt", {}, 403);
  await post(alice, "claim", request("unknown"), 400);
  await post(alice, "claim", request("red", "red"), 400);
  await post(alice, "claim", request(), 400);
  await post(alice, "claim", { ...request("red"), requestId: "invalid" }, 400);
  await post(alice, "status", { payload: "x".repeat(4096) }, 413);
  for (const [contentType, origin, body, status] of [
    ["text/plain", "", "{}", 415],
    ["application/json", "https://example.org", "{}", 403],
    ["application/json", "", "[]", 400],
    ["application/json", "", "{", 400],
  ] as const) {
    const response = await fetch(url() + "/v1/status", {
      method: "POST",
      body,
      headers: {
        "content-type": contentType,
        authorization: "Bearer " + alice,
        ...(origin ? { origin } : {}),
      },
    });
    assert.equal(response.status, status);
    await response.body?.cancel();
  }
});

test("lab configuration requires distinct credentials and a local listener", async () => {
  await assert.rejects(startLabBroker({ ...config, workerTokens: [alice, red] }), /distinct/);
  await assert.rejects(startLabBroker({ ...config, backendToken: "short" }), /distinct/);
  await assert.rejects(startLabBroker({ ...config, host: "0.0.0.0" }), /loopback/);
  await assert.rejects(
    startLabBroker({ ...config, receivers: { red: { token: red, appHash: "bad" } } }),
    /app hash/,
  );
});

test("one broker owns its private journal until shutdown", async (t) => {
  const { directory, post } = await lab(t);
  const database = join(directory, "lab.sqlite");
  assert.equal((await stat(database)).mode & 0o777, 0o600);
  await assert.rejects(startLabBroker({ ...config, database }), /locked/);
  await post(alice, "claim", request("red"));
  const link = join(directory, "link.sqlite");
  await symlink(database, link);
  await assert.rejects(startLabBroker({ ...config, database: link }), /private/);
  await chmod(database, 0o644);
  await assert.rejects(startLabBroker({ ...config, database }), /private/);
});

test("only armed handsets can receive challenges, and availability expires independently of leases", async (t) => {
  const { post, advance } = await lab(t);
  const job = request("red");
  await post(alice, "claim", job);
  await post(bob, "claim", request("red"), 202);
  const challengeBody = { ...challenge(), reservationId: job.requestId };
  await post(backend, "challenge", challengeBody, 409);
  await post(alice, "ready", { alias: "red" }, 403);
  await post(blue, "ready", { alias: "red" }, 403);
  await post(red, "ready", { alias: "red" });
  assert.deepEqual((await post(alice, "receivers", {})).receivers, [
    { alias: "blue", ready: false, busy: false, queued: 0 },
    { alias: "green", ready: false, busy: false, queued: 0 },
    { alias: "red", ready: true, busy: true, queued: 1 },
  ]);
  advance(30000);
  await post(backend, "challenge", challengeBody, 409);
  await post(red, "ready", { alias: "red" });
  await post(backend, "challenge", challengeBody);
});

test("Node and the Android app share a zero-padded delivery checksum", () => {
  assert.equal(
    labMessage("west-1", "0123456789abcdef0123456789abcdef", "000013", "hnNLc+a9bvN"),
    "Relay QA v1 west-1 0123456789abcdef0123456789abcdef 000013 07d7ca2e\nhnNLc+a9bvN",
  );
});
