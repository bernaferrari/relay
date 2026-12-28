import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { chmod, link, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test, { type TestContext } from "node:test";
import type { FleetInspection } from "@relay/protocol/fleet";
import { admin, coordinatorFor, gateway, mock, origin } from "./identity-gateway.test-helper.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const focus = { jobId: "smoke-02", index: 1, digest: hash("plan"), caseHash: hash("case") };
const query = new URLSearchParams({ ...focus, index: String(focus.index) }).toString();
const inspectPath = "/api/inspect?" + query;
const content = "A reviewed screenshot transcript.";
const file = { type: "text/plain", hash: hash(content), attempt: 1 } as const;
const mediaPath = "/api/media?" + query + "&asset=" + file.hash;
const inspection: FleetInspection = {
  focus,
  reportHash: hash("report"),
  durationMs: 1600,
  result: "review",
  category: "selector",
  mixed: false,
  truncated: false,
  attempts: [
    {
      index: 1,
      status: "failed",
      durationMs: 1600,
      cleaned: true,
      steps: [{ index: 1, status: "failed", operation: "click", durationMs: 300 }],
    },
  ],
  media: [file],
  history: [],
};
const invite = { action: "invite", worker: "west", revision: 8 };
const configure = { action: "configure", worker: "west", revision: 8, profile: "desktop" };

async function lab(t: TestContext, options: { noMedia?: boolean; viewer?: boolean } = {}) {
  const worker = {
    id: "west",
    targets: ["desktop"],
    seenAt: 7,
    online: false,
    draining: true,
    controlRevision: 8,
    agent: { paired: true, profiles: ["desktop", "mobile"] },
  };
  const job = {
    id: focus.jobId,
    target: "desktop",
    createdAt: 1,
    deadline: 100,
    digest: focus.digest,
    tests: 1,
    status: "failed",
    shards: [{ index: 1, tests: 1, state: "failed", updatedAt: 8 }],
  };
  const snapshot = { access: "operator", now: 10, workers: [worker], jobs: [job], incidents: [] };
  const code = randomBytes(32).toString("base64url");
  const invitation = { code, expiresAt: Date.now() + 60000 };
  const responses: Record<string, unknown> = {
    status: snapshot,
    inspect: inspection,
    invite: invitation,
    configure: { ok: true },
  };
  const { dir, credential, calls, token } = await coordinatorFor(t, responses);
  const mediaRoot = join(dir, "media");
  await mkdir(mediaRoot, { mode: 0o700 });
  const path = join(mediaRoot, [focus.digest, inspection.reportHash, file.hash].join("-"));
  const config = {
    origin,
    workspace: "QA",
    access: options.viewer ? ("viewer" as const) : ("operator" as const),
    providers: [mock.google, mock.okta],
    credential,
    sessionMinutes: 5,
    ...(!options.noMedia && { mediaRoot }),
  };
  const web = await gateway(t, { config });
  const owner = await web.signIn("google");
  const { csrf } = await web.session(owner);
  const media = (range?: string) =>
    web.send(mediaPath, owner, range === undefined ? {} : { range });
  const change = (value: unknown, headers: Record<string, string> = {}) =>
    web.send(
      "/api/workers",
      owner,
      { "content-type": "application/json", origin, "x-relay-csrf": csrf, ...headers },
      "POST",
      typeof value === "string" ? value : JSON.stringify(value),
    );
  return {
    ...web,
    config,
    token,
    owner,
    path,
    mediaRoot,
    media,
    change,
    calls,
    snapshot,
    responses,
    invitation,
  };
}

test("inspection, media and worker controls require an authenticated session and separate permissions", async (t) => {
  const site = await lab(t);
  const viewer = await site.signIn("google", {
    ...admin,
    sub: "observer",
    email: "observer@example.test",
  });
  const reviewer = await site.signIn("okta", { sub: "reviewer-0123" });
  for (const path of [inspectPath, mediaPath]) {
    assert.equal((await site.send(path)).status, 401);
    assert.equal((await site.send(path, viewer)).status, 403);
  }
  assert.equal((await site.send(mediaPath, reviewer)).status, 403);
  assert.equal((await site.send("/api/workers", "", {}, "POST")).status, 401);
  assert.equal(
    (
      await site.send(
        "/api/workers",
        reviewer,
        {
          origin,
          "x-relay-csrf": (await site.session(reviewer)).csrf,
          "content-type": "application/json",
        },
        "POST",
        JSON.stringify(invite),
      )
    ).status,
    403,
  );
  assert.equal((await site.change(invite, { "x-relay-csrf": "wrong" })).status, 403);
  assert.equal((await site.change(invite, { origin: "https://other.example.test" })).status, 403);
  assert.equal(site.calls.length, 0);
  await writeFile(site.path, content, { mode: 0o600 });
  const result = await site.send(inspectPath, reviewer);
  assert.equal(result.status, 200);
  assert.deepEqual(JSON.parse(result.body), { ...inspection, media: [] });
  assert.deepEqual(site.calls, [{ action: "status" }, { action: "inspect", focus }]);
  const capped = await lab(t, { viewer: true });
  assert.equal((await capped.send(inspectPath, capped.owner)).status, 403);
  assert.equal((await capped.change(invite)).status, 403);
  assert.deepEqual(capped.calls, []);
  const off = await lab(t, { noMedia: true });
  assert.equal((await off.media()).status, 403);
  assert.deepEqual(JSON.parse((await off.send(inspectPath, off.owner)).body).media, []);
});

test("malformed, duplicate, stale or mismatched selections cannot expose evidence", async (t) => {
  const site = await lab(t);
  for (const path of [
    inspectPath + "&index=1",
    inspectPath + "&actor=admin",
    inspectPath + "&asset=" + file.hash,
    inspectPath.replace("index=1", "index=01"),
    inspectPath.replace("index=1", "index=129"),
    inspectPath.replace(focus.digest, "invalid"),
    mediaPath.replace(file.hash, "invalid"),
    "/api/media?" + query,
  ])
    assert.equal((await site.send(path, site.owner)).status, 400, path);
  assert.equal(site.calls.length, 0);
  for (const path of [
    inspectPath.replace(focus.digest, hash("old")),
    inspectPath.replace("index=1", "index=2"),
    inspectPath.replace(focus.jobId, "archived"),
  ])
    assert.equal((await site.send(path, site.owner)).status, 409);
  assert.ok(site.calls.every((c) => c.action === "status"));
  for (const inspect of [
    { ...inspection, focus: { ...focus, caseHash: hash("other") } },
    { ...inspection, internal: "raw-run-secret" },
  ]) {
    site.responses.inspect = inspect;
    const reply = await site.send(inspectPath, site.owner);
    assert.equal(reply.status, 409);
    assert.doesNotMatch(reply.body, /raw-run-secret/);
  }
  site.responses.inspect = inspection;
  site.snapshot.access = "viewer";
  assert.equal((await site.send(inspectPath, site.owner)).status, 403);
  assert.equal((await site.change(configure)).status, 403);
});

test("private media must be explicitly listed for the selected report and hash verified on every request", async (t) => {
  const site = await lab(t);
  for (const mediaRoot of ["/", "relative"])
    await assert.rejects(gateway(t, { config: { ...site.config, mediaRoot } }));
  const list = async () => JSON.parse((await site.send(inspectPath, site.owner)).body).media;
  assert.deepEqual(await list(), []);
  assert.equal((await site.media()).status, 404);
  const publish = (text: string) => writeFile(site.path, text, { mode: 0o600 });
  await publish(content);
  assert.deepEqual(await list(), [file]);
  site.responses.inspect = { ...inspection, media: [] };
  assert.equal((await site.media()).status, 404);
  site.responses.inspect = { ...inspection, reportHash: hash("changed report") };
  assert.equal((await site.media()).status, 404);
  site.responses.inspect = inspection;
  const reply = await site.media();
  assert.equal(reply.status, 200);
  assert.equal(reply.body, content);
  assert.match(reply.headers["content-type"] ?? "", /^text\/plain/);
  assert.match(reply.headers["cache-control"] ?? "", /no-store/);
  assert.match(String(reply.headers["content-security-policy"]), /sandbox/);
  assert.equal(reply.headers["x-content-type-options"], "nosniff");
  assert.equal(site.audit.at(-1)?.action, "media");
  assert.equal(site.audit.at(-1)?.jobId, focus.jobId);
  await publish("unreviewed private material");
  const changed = await site.media();
  assert.equal(changed.status, 404);
  assert.doesNotMatch(changed.body, /unreviewed|private material/);
  await publish(content);
  await chmod(site.path, 0o644);
  assert.equal((await site.media()).status, 404);
  await chmod(site.path, 0o600);
  await chmod(site.mediaRoot, 0o755);
  assert.equal((await site.media()).status, 404);
  await chmod(site.mediaRoot, 0o700);
  const alias = site.path + ".alias";
  await link(site.path, alias);
  assert.equal((await site.media()).status, 404);
  await rm(site.path);
  await symlink(alias, site.path);
  assert.equal((await site.media()).status, 404);
  assert.deepEqual(await list(), []);
});

test("evidence supports a single byte range, clamps the final byte and never serves malformed or unsatisfiable ranges", async (t) => {
  const site = await lab(t);
  await writeFile(site.path, content, { mode: 0o600 });
  const last = content.length - 1;
  for (const [range, start, end] of [
    ["bytes=0-0", 0, 0],
    ["bytes=1-8", 1, 8],
    ["bytes=5-", 5, last],
    ["bytes=-5", last - 4, last],
    ["bytes=9-9999", 9, last],
  ] as const) {
    const reply = await site.media(range);
    assert.equal(reply.status, 206);
    assert.equal(reply.headers["accept-ranges"], "bytes");
    assert.equal(
      reply.headers["content-range"],
      "bytes " + start + "-" + end + "/" + content.length,
    );
    assert.equal(reply.body, content.slice(start, end + 1));
    assert.equal(reply.headers["content-length"], String(end - start + 1));
  }
  for (const range of [
    "bytes=40-",
    "bytes=5-3",
    "bytes=-0",
    "bytes=-",
    "bytes=1-2,4-5",
    "lines=0-5",
    "bytes=1e3-",
  ]) {
    const reply = await site.media(range);
    assert.equal(reply.status, 416, range);
    assert.equal(reply.headers["content-range"], "bytes */" + content.length);
    assert.equal(reply.body, "");
  }
});

test("worker changes require current idle, paused, offline state and never write pairing secrets to the journal", async (t) => {
  const site = await lab(t);
  for (const input of [
    "{",
    " ".repeat(2049),
    { ...invite, role: "admin" },
    { ...configure, profile: "../other" },
    { ...invite, revision: -1 },
  ]) {
    assert.equal((await site.change(input)).status, 400);
  }
  assert.equal((await site.change(invite, { "content-type": "text/plain" })).status, 400);
  assert.equal(site.calls.length, 0);
  for (const input of [
    { ...invite, revision: 7 },
    { ...invite, worker: "unknown" },
  ])
    assert.equal((await site.change(input)).status, 409);
  const worker = site.snapshot.workers[0]!;
  for (const state of [{ draining: false }, { online: true }, { jobId: focus.jobId, index: 1 }]) {
    site.snapshot.workers = [{ ...worker, ...state }];
    assert.equal((await site.change(configure)).status, 409);
  }
  site.snapshot.workers = [worker];
  assert.ok(site.calls.splice(0).every((c) => c.action === "status"));
  const pairing = await site.change(invite);
  assert.equal(pairing.status, 200);
  assert.deepEqual(JSON.parse(pairing.body), site.invitation);
  assert.match(pairing.headers["cache-control"] ?? "", /no-store/);
  const applied = await site.change(configure);
  assert.equal(applied.status, 200);
  assert.deepEqual(JSON.parse(applied.body), { ok: true });
  assert.deepEqual(site.calls, [{ action: "status" }, invite, { action: "status" }, configure]);
  assert.deepEqual(
    site.audit.slice(-2).map((e) => [e.action, e.outcome]),
    [
      ["invite", "allowed"],
      ["configure", "allowed"],
    ],
  );
  const journal = (await site.send("/api/audit", site.owner)).body + JSON.stringify(site.audit);
  for (const secret of [site.invitation.code, site.token, site.mediaRoot])
    assert.ok(!journal.includes(secret));
});

test("session expiry during a coordinator lookup interrupts changes and protected evidence reads", async (t) => {
  const site = await lab(t);
  site.responses.status = {
    toJSON() {
      site.advance(300001);
      return site.snapshot;
    },
  };
  assert.equal((await site.change(invite)).status, 401);
  assert.deepEqual(site.calls, [{ action: "status" }]);
  for (const media of [true, false]) {
    const lab2 = await lab(t);
    await writeFile(lab2.path, content, { mode: 0o600 });
    lab2.responses.inspect = {
      toJSON() {
        lab2.advance(300001);
        return inspection;
      },
    };
    const reply = media ? await lab2.media() : await lab2.send(inspectPath, lab2.owner);
    assert.equal(reply.status, 401);
    assert.ok(!reply.body.includes(content));
  }
});
