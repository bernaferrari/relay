import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { FleetCommand, FleetRole } from "@relay/protocol";
import { admin, gateway } from "./identity-gateway.test-helper.js";

const jobId = "suite-01";
const recoveryId = randomUUID();
const incident = {
  id: "c".repeat(64),
  kind: "assertion",
  target: "desktop",
  state: "passing",
  firstJob: jobId,
  lastJob: jobId,
  occurrences: 1,
  affected: 1,
  possibleFlake: false,
  updatedAt: 10,
};
const drain = { action: "drain", worker: "west", expectedRevision: 2 } as const;

// Keep the coordinator stateless. Every role sees the exact same preconditions.
async function workspace(
  t: TestContext,
  name = "alpha",
  access: "viewer" | "operator" = "operator",
) {
  const origin = "https://" + name + ".example.test";
  const dir = await mkdtemp(join(tmpdir(), "fleet-permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const token = randomBytes(32).toString("base64url");
  const digest = randomBytes(32).toString("hex");
  const caseHash = randomBytes(32).toString("hex");
  const job = {
    id: jobId,
    target: name,
    createdAt: 1,
    deadline: 100,
    digest,
    tests: 1,
    status: "passed",
    shards: [{ index: 1, tests: 1, state: "passed", updatedAt: 10 }],
  };
  const worker = { targets: [name], seenAt: 1, online: true, draining: false, controlRevision: 2 };
  const snapshot = {
    access: "operator",
    now: 10,
    jobs: [
      job,
      { ...job, id: "pending", status: "queued", shards: [{ ...job.shards[0], state: "queued" }] },
      {
        ...job,
        id: "held",
        status: "cancelled",
        shards: [{ ...job.shards[0], state: "cancelled", worker: "north" }],
      },
    ],
    workers: [
      { ...worker, id: "west" },
      { ...worker, id: "east", draining: true },
      { ...worker, id: "north", jobId: "held", index: 1, quarantined: true, recoveryId },
    ],
    incidents: [incident],
  };
  const cases = { tests: [{ caseHash, status: "passed", steps: 2, attempts: 1, durationMs: 21 }] };
  const events = { events: [{ at: 10, action: "passed", jobId }] };
  const responses: Record<string, unknown> = {
    status: snapshot,
    cases,
    events,
    cancel: { id: "pending", digest, status: "cancelled" },
    rerun: { ok: true, jobId: "rerun-" + randomUUID() },
    drain: { ok: true },
    enable: { ok: true },
    acknowledge: { ok: true },
    review: { ...incident, owner: "qa", state: "resolved" },
  };
  const calls: Record<string, unknown>[] = [];
  const coordinator = createServer((req, res) => {
    let data = "";
    req.setEncoding("utf8");
    req.on("data", (chunk) => (data += chunk));
    req.on("end", () => {
      const message = JSON.parse(data);
      calls.push(message);
      if (
        req.method !== "POST" ||
        req.url !== "/v1/" + message.action ||
        req.headers.authorization !== "Bearer " + token ||
        req.headers.cookie
      ) {
        res.writeHead(403).end("{}");
        return;
      }
      res
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(responses[message.action]));
    });
  });
  coordinator.listen(0, "127.0.0.1");
  await once(coordinator, "listening");
  t.after(async () => {
    coordinator.close();
    coordinator.closeAllConnections();
    await once(coordinator, "close");
  });
  const address = coordinator.address();
  assert.ok(address && typeof address !== "string");
  const url = "http://127.0.0.1:" + address.port;
  const credential = join(dir, "fleet.json");
  await writeFile(credential, JSON.stringify({ url, token }), { mode: 0o600 });
  const web = await gateway(t, { origin, workspace: name, credential, access });
  async function login(role: FleetRole) {
    const cookie =
      role === "admin"
        ? await web.signIn("google", admin)
        : role === "viewer"
          ? await web.signIn("google", {
              ...admin,
              sub: "viewer",
              email: "viewer@example.test",
              role: "admin",
            })
          : role === "reviewer"
            ? await web.signIn("okta", { sub: "reviewer-0123" })
            : await web.signIn("okta", { groups: ["QA"] });
    const { csrf, user, workspace } = await web.session(cookie);
    assert.equal(workspace, name);
    const post = (command: unknown, headers: Record<string, string> = {}) =>
      web.send(
        "/api/command",
        cookie,
        {
          origin,
          "content-type": "application/json",
          "x-relay-csrf": csrf,
          ...headers,
        },
        "POST",
        JSON.stringify({ command }),
      );
    return { cookie, csrf, user, post };
  }
  const casePath = "/api/cases?jobId=" + jobId + "&index=1&digest=" + digest;
  return {
    ...web,
    login,
    origin,
    token,
    url,
    digest,
    casePath,
    cases,
    events,
    snapshot,
    responses,
    calls,
  };
}

test("each Fleet role can read cases and only its permitted actions reach the coordinator", async (t) => {
  const site = await workspace(t);
  const { digest } = site;
  const review = {
    action: "review",
    id: incident.id,
    jobId,
    owner: "qa",
    expectedOwner: null,
    expectedUpdatedAt: 10,
  } as const;
  const checks: [FleetCommand, FleetRole[]][] = [
    [{ ...review, decision: "assign" }, ["reviewer", "operator", "admin"]],
    [{ ...review, decision: "resolve" }, ["reviewer", "operator", "admin"]],
    [{ action: "cancel", jobId: "pending", digest }, ["operator", "admin"]],
    [{ action: "rerun", jobId, digest, requestId: randomUUID() }, ["operator", "admin"]],
    [drain, ["admin"]],
    [{ action: "enable", worker: "east", expectedRevision: 2 }, ["admin"]],
    [
      {
        action: "acknowledge",
        worker: "north",
        jobId: "held",
        index: 1,
        expectedUpdatedAt: 10,
        confirmStopped: true,
        recoveryId,
      },
      ["admin"],
    ],
  ];
  for (const role of ["viewer", "reviewer", "operator", "admin"] as const) {
    const { cookie, post, user } = await site.login(role);
    assert.equal(user.role, role);
    const login = site.audit.at(-1)!;
    const status = await site.send("/api/status", cookie);
    assert.equal(status.status, 200);
    assert.equal(JSON.parse(status.body).mode, role === "viewer" ? "viewer" : "operator");
    for (const secret of [site.token, site.url, cookie]) assert.ok(!status.body.includes(secret));
    const cases = await site.send(site.casePath, cookie);
    assert.equal(cases.status, 200);
    assert.deepEqual(JSON.parse(cases.body), site.cases);
    assert.deepEqual(site.calls.splice(0), [
      { action: "status" },
      { action: "status" },
      { action: "cases", jobId, index: 1, digest },
    ]);
    const events = await site.send("/api/events?jobId=" + jobId, cookie);
    assert.equal(events.status, role === "viewer" ? 403 : 200);
    if (role !== "viewer") assert.deepEqual(JSON.parse(events.body), site.events);
    assert.deepEqual(
      site.calls.splice(0),
      role === "viewer" ? [] : [{ action: "status" }, { action: "events", jobId }],
    );
    for (const [command, allowed] of checks) {
      const permitted = allowed.includes(role);
      const reply = await post(command);
      assert.equal(reply.status, permitted ? 200 : 403, role + " " + command.action);
      assert.deepEqual(site.calls.splice(0), permitted ? [{ action: "status" }, command] : []);
      const record = site.audit.at(-1)!;
      assert.equal(record.action, command.action === "review" ? command.decision : command.action);
      assert.equal(record.actor, login.actor);
      assert.equal(record.provider, user.provider);
      assert.equal(record.outcome, permitted ? "allowed" : "denied");
    }
  }
});

test("identity headers, forged request fields and other origins cannot grant Fleet access", async (t) => {
  const site = await workspace(t);
  const forged = {
    "x-forwarded-user": admin.email,
    "x-relay-role": "admin",
    "x-goog-authenticated-user-email": admin.email,
    authorization: "Bearer " + site.token,
  };
  for (const path of ["/api/status", "/api/events", site.casePath, "/api/live"]) {
    assert.equal((await site.send(path, "", forged)).status, 401);
  }
  const viewer = await site.login("viewer");
  const owner = await site.login("admin");
  assert.equal((await viewer.post(drain, forged)).status, 403);
  assert.equal((await viewer.post({ ...drain, role: "admin" })).status, 400);
  assert.equal((await owner.post(drain, { "x-relay-csrf": viewer.csrf })).status, 403);
  assert.equal((await owner.post(drain, { origin: "https://sibling.example.test" })).status, 403);
  assert.equal((await owner.post(drain, { "sec-fetch-site": "same-site" })).status, 403);
  assert.equal(
    (
      await owner.post(drain, {
        host: "sibling.example.test",
        "x-forwarded-host": new URL(site.origin).host,
      })
    ).status,
    421,
  );
  assert.equal(
    (await site.send(site.casePath, owner.cookie, { origin: "https://sibling.example.test" }))
      .status,
    403,
  );
  assert.equal(
    (
      await site.send(
        "/api/command",
        owner.cookie,
        {
          origin: site.origin,
          "content-type": "application/json",
          "x-relay-csrf": owner.csrf,
        },
        "POST",
        JSON.stringify({
          command: drain,
          credential: "/tmp/other.json",
          workspace: "other",
          actor: "admin",
        }),
      )
    ).status,
    400,
  );
  assert.deepEqual(site.calls, []);
});

test("separate deployments isolate cookies, CSRF, worker commands and case results even with shared providers and job IDs", async (t) => {
  const a = await workspace(t);
  const b = await workspace(t, "bravo");
  const first = await a.login("admin");
  const second = await b.login("admin");
  assert.equal((await b.send("/api/status", first.cookie)).status, 401);
  assert.equal((await b.send(b.casePath, first.cookie)).status, 401);
  assert.equal(
    (await b.send("/api/status", second.cookie, { host: new URL(a.origin).host })).status,
    421,
  );
  assert.equal((await second.post(drain, { "x-relay-csrf": first.csrf })).status, 403);
  assert.equal((await second.post(drain, { origin: a.origin })).status, 403);
  assert.deepEqual(b.calls, []);
  assert.equal((await b.send(a.casePath, second.cookie)).status, 409);
  assert.deepEqual(b.calls.splice(0), [{ action: "status" }]);
  const cases = await b.send(b.casePath, second.cookie, {
    "x-forwarded-host": new URL(a.origin).host,
    "x-relay-workspace": "alpha",
  });
  assert.deepEqual(JSON.parse(cases.body), b.cases);
  assert.deepEqual(b.calls.splice(0), [
    { action: "status" },
    { action: "cases", jobId, index: 1, digest: b.digest },
  ]);
  assert.equal((await second.post(drain, { "x-relay-workspace": "alpha" })).status, 200);
  assert.deepEqual(b.calls, [{ action: "status" }, drain]);
  assert.deepEqual(a.calls, []);
});

test("a read-only deployment or coordinator caps an admin grant and malformed evidence stays private", async (t) => {
  const limited = await workspace(t, "read", "viewer");
  const capped = await limited.login("admin");
  assert.equal(capped.user.role, "viewer");
  assert.equal((await capped.post(drain)).status, 403);
  assert.deepEqual(limited.calls, []);
  const site = await workspace(t);
  const elevated = await site.login("admin");
  site.snapshot.access = "viewer";
  assert.equal((await elevated.post(drain)).status, 403);
  assert.deepEqual(site.calls.splice(0), [{ action: "status" }]);
  site.responses.cases = { tests: [{ ...site.cases.tests[0], raw: "internal-steps" }] };
  const reply = await site.send(site.casePath, elevated.cookie);
  assert.equal(reply.status, 502);
  assert.ok(!reply.body.includes("internal-steps"));
  assert.equal(
    (await site.send(site.casePath.replace("index=1", "index=0"), elevated.cookie)).status,
    400,
  );
  assert.deepEqual(site.calls, [
    { action: "status" },
    { action: "cases", jobId, index: 1, digest: site.digest },
  ]);
});
