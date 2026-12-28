import assert from "node:assert/strict";
import { once } from "node:events";
import { get, type IncomingMessage } from "node:http";
import { DatabaseSync } from "node:sqlite";
import test, { type TestContext } from "node:test";
import { mkdtemp, chmod, rm, symlink, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cookie, admin, gateway, mock, origin } from "./identity-gateway.test-helper.js";
import type { WebConfig } from "./access.js";
import { createIdentity } from "./identity.js";
import { webState, auditLimit } from "./state.js";

const user = { ...admin, email: "test@example.test", sub: "007" };
const hosted: WebConfig = {
  workspace: "QA",
  origin,
  credential: "/not-read-at-login.json",
  access: "operator",
  providers: [mock.okta, mock.google],
};
const headers = (csrf: string) => ({
  origin,
  "x-relay-csrf": csrf,
  "content-type": "application/json",
});
async function directory(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "fleet-session-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test("a private workspace survives a restart without storing cookie credentials, and consumes each redirected sign-in once", async (t) => {
  const dir = await directory(t);
  const config = { ...hosted, stateDirectory: join(dir, "db"), sessionMinutes: 10 };
  const first = await gateway(t, { config });
  const session = await first.signIn("google");
  const initial = await first.session(session);
  const pending = await first.begin("okta", { groups: ["QA"] });
  await first.close();
  const path = join(dir, "db", "fleet-web.sqlite");
  assert.equal((await stat(path)).mode & 0o077, 0);
  const bytes = await readFile(path);
  for (const secret of [
    session.split("=")[1]!,
    pending.signin.split("=")[1]!,
    initial.csrf,
    mock.google.clientSecret,
    "test-only-access",
  ])
    assert.ok(!bytes.includes(secret));
  const second = await gateway(t, { config });
  const restored = await second.session(session);
  assert.deepEqual(restored.user, initial.user);
  assert.equal(restored.csrf, initial.csrf);
  assert.equal(restored.expiresAt, initial.expiresAt);
  assert.equal(restored.persistent, true);
  assert.deepEqual(restored.permissions, initial.permissions);
  const third = await gateway(t, { config });
  const callbacks = await Promise.all([
    second.send(pending.callback, pending.signin),
    third.send(pending.callback, pending.signin),
  ]);
  assert.deepEqual(
    new Set(callbacks.map((r) => r.headers.location)),
    new Set(["/?error=login", "/fleet"]),
  );
  const logout = await third.send("/auth/logout", session, headers(initial.csrf), "POST");
  assert.equal(logout.status, 200);
  assert.equal((await second.session(session)).user, undefined);
  const next = await second.signIn("google");
  second.advance(600001);
  assert.equal((await second.session(next)).user, undefined);
});

test("permission changes invalidate old browser sessions and pending callbacks without losing the audit log", async (t) => {
  const config = { ...hosted, stateDirectory: await directory(t) };
  const first = await gateway(t, { config });
  const session = await first.signIn("google");
  const pending = await first.begin("google");
  const changed = {
    ...config,
    providers: [
      { ...mock.google, rules: [{ role: "admin", email: admin.email, permissions: ["audit"] }] },
    ],
  };
  const second = await gateway(t, { config: changed });
  assert.equal((await second.session(session)).user, undefined);
  assert.equal((await first.session(session)).user, undefined);
  assert.equal(
    (await second.send(pending.callback, pending.signin)).headers.location,
    "/?error=login",
  );
  const next = await second.signIn("google");
  assert.deepEqual((await second.session(next)).permissions, ["audit"]);
  const history = JSON.parse((await second.send("/api/audit?q=login", next)).body);
  assert.deepEqual(
    history.entries.map((r: { outcome: string }) => r.outcome),
    ["allowed", "failed", "allowed"],
  );
  const third = await gateway(t, { config });
  assert.equal((await third.session(session)).user, undefined);
  assert.equal((await third.session(next)).user, undefined);
});

test("a failed audit write rolls back the sign-in before setting a session cookie", async (t) => {
  const stateDirectory = await directory(t);
  const site = await gateway(t, { config: { ...hosted, stateDirectory } });
  const pending = await site.begin("google");
  const db = new DatabaseSync(join(stateDirectory, "fleet-web.sqlite"));
  t.after(() => db.close());
  db.exec(`CREATE TRIGGER unavailable BEFORE INSERT ON fleet_audit
    WHEN new.outcome='allowed' BEGIN SELECT RAISE(ABORT,'audit unavailable'); END`);
  const failed = await site.send(pending.callback, pending.signin);
  assert.equal(failed.headers.location, "/?error=login");
  assert.ok(
    !failed.headers["set-cookie"]?.some((value) => value.startsWith("__Host-relay-session=")),
  );
  assert.equal(db.prepare("SELECT count(*) AS n FROM fleet_sessions").get()?.n, 0);
  assert.equal(db.prepare("SELECT outcome FROM fleet_audit").get()?.outcome, "failed");
  db.exec("DROP TRIGGER unavailable");
  assert.ok(await site.signIn("google"));
});

test("workspace admins search and page the journal and revoke one actor across sessions, even after restart", async (t) => {
  const config = { ...hosted, stateDirectory: await directory(t) };
  const first = await gateway(t, { config });
  const owner = await first.signIn("google");
  const current = await first.session(owner);
  const member = await first.signIn("google", user);
  const member2 = await first.signIn("google", user);
  const helper = await first.signIn("okta", { groups: ["QA"] });
  assert.equal((await first.send("/api/audit")).status, 401);
  assert.equal((await first.send("/api/audit", member)).status, 403);
  for (const search of [
    "q=a&q=b",
    "after=1",
    "before=-1",
    "before=2.0",
    "limit=101",
    "limit=0",
    "outcome=ok",
    "q=" + "x".repeat(129),
  ])
    assert.equal((await first.send("/api/audit?" + search, owner)).status, 400);
  const events = async (query: string) =>
    JSON.parse((await first.send("/api/audit?" + query, owner)).body);
  const a = await events("q=GOOGLE&outcome=allowed&limit=2");
  assert.equal(a.entries.length, 2);
  assert.ok(a.entries.every((e: { self: boolean }) => !e.self));
  assert.equal(a.next, a.entries[1].id);
  const b = await events("q=GOOGLE&outcome=allowed&limit=2&before=" + a.next);
  assert.equal(b.entries.length, 1);
  assert.equal(b.entries[0].self, true);
  assert.equal(b.next, undefined);
  assert.equal((await events("q=%25")).entries.length, 0);
  assert.equal((await events("outcome=denied")).entries.length, 1);
  const target = a.entries[0].actor;
  assert.equal(a.entries[1].actor, target);
  const revoke = (session: string, csrf: string, actor: string) =>
    first.send("/api/revoke", session, headers(csrf), "POST", JSON.stringify({ actor }));
  assert.equal((await revoke(owner, "bad", target)).status, 403);
  assert.equal((await revoke(helper, (await first.session(helper)).csrf, target)).status, 403);
  assert.equal((await revoke(owner, current.csrf, b.entries[0].actor)).status, 400);
  assert.equal((await revoke(owner, current.csrf, "unknown")).status, 400);
  const request = get({
    hostname: "127.0.0.1",
    port: first.port,
    path: "/api/live",
    headers: { host: new URL(origin).host, cookie: member },
  });
  const [stream] = (await once(request, "response")) as [IncomingMessage];
  assert.equal(stream.statusCode, 200);
  stream.setEncoding("utf8");
  stream.setTimeout(10000, () => stream.destroy(Error("The stream did not close.")));
  let feed = "";
  stream.on("data", (part) => (feed += part));
  const closed = once(stream, "end");
  assert.deepEqual(JSON.parse((await revoke(owner, current.csrf, target)).body), {
    ok: true,
    revoked: 2,
  });
  await closed;
  assert.match(feed, /event: expired\ndata: \{\}\n\n$/);
  assert.deepEqual(JSON.parse((await revoke(owner, current.csrf, target)).body), {
    ok: true,
    revoked: 0,
  });
  assert.equal((await first.session(member)).user, undefined);
  assert.equal((await first.session(member2)).user, undefined);
  assert.equal((await first.session(helper)).user.role, "operator");
  assert.equal((await first.session(owner)).user.role, "admin");
  await first.close();
  const next = await gateway(t, { config });
  assert.equal((await next.session(member)).user, undefined);
  const journal = await next.send("/api/audit?q=revoke&outcome=allowed", owner);
  const logs = JSON.parse(journal.body).entries;
  assert.equal(logs.length, 2);
  assert.equal(logs[0].resource, target);
  assert.equal(logs[0].self, true);
  assert.doesNotMatch(journal.body, /example.test|csrf|relay-session|token|secret/);
});

test("workspace selection is by exact public hostname and each origin has independent sign-in and history", async (t) => {
  const other = {
    ...hosted,
    workspace: "Second",
    origin: "https://b.example.test",
    credential: "/other.json",
  };
  const config = { workspaces: [hosted, other] };
  const web = await gateway(t, { config });
  const session = await web.signIn("google");
  assert.equal((await web.session()).workspaces, undefined);
  const links = (await web.session(session)).workspaces;
  assert.deepEqual(links, [
    { workspace: "QA", origin },
    { workspace: "Second", origin: other.origin },
  ]);
  const sendOther = (path: string, token: string) =>
    web.send(path, token, { host: "b.example.test" });
  assert.equal((await sendOther("/api/audit", session)).status, 401);
  const login = await sendOther("/auth/login/google", "");
  const params = mock.authorize(login.headers.location!, admin);
  assert.equal(
    new URL(login.headers.location!).searchParams.get("redirect_uri"),
    other.origin + "/auth/callback/google",
  );
  const callback = "/auth/callback/google?" + params;
  const signin = cookie(login, "signin");
  assert.equal((await web.send(callback, signin)).headers.location, "/?error=login");
  const session2 = cookie(await sendOther(callback, signin), "session");
  assert.equal((await web.send("/api/audit", session2)).status, 401);
  assert.equal((await sendOther("/api/audit", session2)).status, 200);
  assert.equal(JSON.parse((await sendOther("/api/audit", session2)).body).entries.length, 1);
  const invalid = [
    { ...other, origin: origin + ":8443" },
    { ...other, workspace: "qa" },
    { ...other, credential: hosted.credential },
    { ...other, origin: undefined },
  ];
  for (const item of invalid)
    await assert.rejects(gateway(t, { config: { workspaces: [hosted, item] } }));
  assert.equal(
    (
      await web.send("/api/session", session, {
        host: "unknown.test",
        "x-forwarded-host": "qa.example.test",
      })
    ).status,
    421,
  );
});

test("capability allowlists restrict otherwise authorized commands at the gateway and preserve the role ceiling", async (t) => {
  const rules = [
    { role: "operator", group: "QA", permissions: ["rerun"] },
    { role: "reviewer", subject: "001", permissions: ["assign"] },
  ];
  const site = await gateway(t, { config: { ...hosted, providers: [{ ...mock.okta, rules }] } });
  const token = await site.signIn("okta", { groups: ["QA"], permissions: ["audit", "cancel"] });
  const current = await site.session(token);
  assert.equal(current.user.role, "operator");
  assert.deepEqual(current.permissions.sort(), ["assign", "rerun"]);
  assert.equal((await site.send("/api/events", token)).status, 403);
  assert.equal((await site.send("/api/audit", token)).status, 403);
  const post = (command: unknown) =>
    site.send("/api/command", token, headers(current.csrf), "POST", JSON.stringify({ command }));
  const jobId = "test";
  const digest = "a".repeat(64);
  assert.equal((await post({ action: "cancel", jobId, digest })).status, 403);
  assert.equal(
    (await post({ action: "rerun", requestId: crypto.randomUUID(), jobId, digest })).status,
    503,
  );
  const review = {
    action: "review",
    jobId,
    id: digest,
    owner: "qa",
    expectedOwner: null,
    expectedUpdatedAt: 10,
  };
  assert.equal((await post({ ...review, decision: "assign" })).status, 503);
  assert.equal((await post({ ...review, decision: "resolve" })).status, 403);
  for (const permissions of ["*", "audit", ["cancel", "cancel"], ["audit"], ["unknown"], [null]]) {
    const provider = {
      ...mock.google,
      rules: [{ role: "operator", email: admin.email, permissions }],
    };
    assert.throws(() => createIdentity([provider], origin, mock.transport));
  }
});

test("expiry, volume limits and state paths remain bounded and scoped to a workspace", async (t) => {
  let now = 100;
  const store = webState({ ...hosted, auditDays: 1 }, origin, () => now);
  t.after(() => store.close());
  const query = (q: string) => store.search(new URLSearchParams({ q }), "none");
  store.log({ action: "first", outcome: "allowed" });
  for (let i = 0; i < auditLimit; i++) store.log({ action: "retained", outcome: "allowed" });
  assert.equal(query("first").entries.length, 0);
  assert.equal(query("retained").entries.length, 50);
  now += 86400000;
  assert.equal(query("retained").entries.length, 0);
  const dir = await directory(t);
  const linked = join(dir, "other");
  await symlink(dir, linked);
  for (const stateDirectory of ["relative", linked])
    await assert.rejects(gateway(t, { config: { ...hosted, stateDirectory } }));
  await chmod(dir, 0o755);
  await assert.rejects(gateway(t, { config: { ...hosted, stateDirectory: dir } }));
  await chmod(dir, 0o700);
  const server = await gateway(t, { config: { ...hosted, stateDirectory: dir } });
  await server.close();
  await assert.rejects(
    gateway(t, {
      config: { ...hosted, origin: "https://other.example.test", stateDirectory: dir },
    }),
  );
});
