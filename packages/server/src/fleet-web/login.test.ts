import assert from "node:assert/strict";
import test from "node:test";
import { admin, cookie, gateway, mock, origin } from "./identity-gateway.test-helper.js";

test("hosted gateway exchanges a signed Workspace code, rotates opaque cookies and revokes sessions on sign-out", async (t) => {
  const { session, signIn, send, audit } = await gateway(t);
  const publicInfo = await session();
  assert.deepEqual(publicInfo.providers, [
    { id: "google", label: "Google Workspace" },
    { id: "okta", label: "Okta" },
  ]);
  assert.equal(publicInfo.user, undefined);
  assert.equal(publicInfo.csrf, undefined);
  assert.equal((await send("/api/status")).status, 401);
  const first = await signIn("google");
  const account = await session(first);
  assert.deepEqual(account.user, { provider: "google", name: admin.email, role: "admin" });
  assert.ok(account.csrf);
  const fresh = await signIn("okta", { groups: ["QA"] }, first);
  assert.notEqual(first, fresh);
  assert.equal((await session(first)).user, undefined);
  const next = await session(fresh);
  assert.equal(next.user.role, "operator");
  assert.equal(next.user.provider, "okta");
  assert.notEqual(next.csrf, account.csrf);
  assert.equal((await send("/api/status", fresh + "; " + fresh)).status, 401);
  const logout = (csrf: string, from: string) =>
    send("/auth/logout", fresh, { "x-relay-csrf": csrf, origin: from }, "POST");
  assert.equal((await logout(account.csrf, origin)).status, 403);
  assert.equal((await logout(next.csrf, "https://elsewhere.example.test")).status, 403);
  assert.equal(
    (await send("/auth/logout", fresh, { "x-relay-csrf": next.csrf }, "POST")).status,
    403,
  );
  const loggedOut = await logout(next.csrf, origin);
  assert.equal(loggedOut.status, 200);
  assert.equal(cookie(loggedOut, "session"), "__Host-relay-session=");
  assert.equal((await session(fresh)).user, undefined);
  assert.equal((await logout(next.csrf, origin)).status, 401);
  assert.deepEqual(
    audit.map((e) => e.action),
    ["login", "login", "logout"],
  );
  assert.notEqual(audit[0]?.actor, audit[1]?.actor);
  assert.equal(audit[1]?.actor, audit[2]?.actor);
  for (const secret of [
    first,
    fresh,
    admin.email,
    next.csrf,
    mock.google.clientSecret,
    "test-only-access",
  ])
    assert.ok(!JSON.stringify(audit).includes(secret));
});

test("browser binding, issuer, state, and single-use callbacks are enforced before issuing any session", async (t) => {
  const { send, begin } = await gateway(t);
  const first = await begin("google");
  const second = await begin("google");
  const denied = async (path: string, signin = "") => {
    const result = await send(path, signin);
    assert.equal(result.status, 303);
    assert.equal(result.headers.location, "/?error=login");
    assert.equal(
      result.headers["set-cookie"]?.some((c) => c.startsWith("__Host-relay-session=")),
      false,
    );
  };
  const calls = mock.requests.length;
  await denied(first.callback);
  await denied(first.callback, second.signin);
  await denied(second.callback, second.signin);
  await denied(first.callback.replace("/google?", "/okta?"), first.signin);
  await denied(first.callback, first.signin);
  assert.equal(mock.requests.length, calls);
  const tx = await begin("google");
  const responses = await Promise.all([send(tx.callback, tx.signin), send(tx.callback, tx.signin)]);
  assert.deepEqual(
    new Set(responses.map((r) => r.headers.location)),
    new Set(["/?error=login", "/fleet"]),
  );
  await denied(tx.callback, tx.signin);
});

test("failed token validation and denied user grants have distinct safe outcomes", async (t) => {
  const { send, begin, audit } = await gateway(t);
  const mismatch = await begin("google", { ...admin, nonce: "wrong-nonce" });
  const failed = await send(mismatch.callback, mismatch.signin);
  assert.equal(failed.headers.location, "/?error=login");
  const unapproved = await begin("google", { ...admin, hd: "other.test" });
  const denied = await send(unapproved.callback, unapproved.signin);
  assert.equal(denied.headers.location, "/?error=denied");
  assert.equal(
    denied.headers["set-cookie"]?.some((c) => c.startsWith("__Host-relay-session=")),
    false,
  );
  assert.equal((await send("/auth/login/unknown")).status, 404);
  assert.deepEqual(
    audit.map((e) => e.outcome),
    ["failed", "denied"],
  );
  assert.doesNotMatch(JSON.stringify(audit), /other\.test|wrong-nonce|admin@example/);
});

test("a stale transaction never exchanges its code and a viewer deployment caps even a valid admin", async (t) => {
  const { send, begin, advance, signIn, session } = await gateway(t, { access: "viewer" });
  const old = await begin("google");
  const requests = mock.requests.length;
  advance(300000);
  const expired = await send(old.callback, old.signin);
  assert.equal(expired.headers.location, "/?error=login");
  assert.equal(mock.requests.length, requests);
  const value = await signIn("google");
  const current = await session(value);
  assert.equal(current.user.role, "viewer");
  assert.equal((await send("/api/events", value)).status, 403);
  advance(299999);
  assert.equal((await session(value)).user.role, "viewer");
  advance(1);
  assert.equal((await session(value)).user, undefined);
  assert.equal((await send("/api/status", value)).status, 401);
});
