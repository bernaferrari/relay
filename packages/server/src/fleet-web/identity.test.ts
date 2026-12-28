import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import type { JWTPayload } from "jose";
import { identityFixture } from "./identity-fixture.test-helper.js";
import { createIdentity, FleetIdentityDenied } from "./identity.js";

const origin = "https://qa.example.test";
const mock = await identityFixture();
const workspace = { email: "member@example.test", email_verified: true, hd: "example.test" };
function service(transport = mock.transport) {
  return createIdentity([mock.google, mock.okta], origin, transport);
}
async function authenticate(
  issuer: ReturnType<typeof createIdentity>,
  id: string,
  claims: JWTPayload,
  typ?: string,
) {
  const pending = await issuer.begin(id);
  return issuer.finish(id, mock.authorize(pending.url, claims, typ), pending);
}

test("only provider labels and ids are public, with exact HTTPS callbacks and fresh PKCE and nonce", async () => {
  const identity = service();
  assert.deepEqual(identity.providers, [
    { id: "google", label: "Google Workspace" },
    { id: "okta", label: "Okta" },
  ]);
  const [first, next] = await Promise.all([identity.begin("google"), identity.begin("google")]);
  for (const key of ["state", "nonce", "verifier"] as const) assert.notEqual(first[key], next[key]);
  const params = new URL(first.url).searchParams;
  assert.equal(params.get("redirect_uri"), origin + "/auth/callback/google");
  assert.equal(params.get("scope"), "openid profile email");
  assert.equal(params.get("response_type"), "code");
  assert.equal(params.get("response_mode"), "query");
  assert.equal(params.get("state"), first.state);
  assert.equal(params.get("nonce"), first.nonce);
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(
    params.get("code_challenge"),
    createHash("sha256").update(first.verifier).digest("base64url"),
  );
  assert.ok(!first.url.includes(mock.google.clientSecret) && !first.url.includes(first.verifier));
  assert.equal(mock.requests.filter((r) => r.url.includes("openid-configuration")).length, 1);
  const callback = mock.authorize(first.url, workspace);
  const account = await identity.finish("google", callback, first);
  assert.equal(account.role, "viewer");
  assert.equal(account.name, workspace.email);
  assert.match(account.id, /^oidc-[a-f0-9]{64}$/);
  const exchanged = mock.requests.find((r) => r.url.endsWith("/token"))!;
  const form = exchanged.init.body;
  assert.ok(form instanceof URLSearchParams);
  assert.equal(form.get("code_verifier"), first.verifier);
  assert.equal(form.get("redirect_uri"), params.get("redirect_uri"));
  assert.equal(form.get("client_secret"), mock.google.clientSecret);
  assert.equal(new Headers(exchanged.init.headers).has("authorization"), false);
  assert.equal(JSON.stringify(account).includes("test-only-access"), false);
  await assert.rejects(identity.finish("google", callback, first), /sign-in failed/);
});

test("Google grants require authoritative email and Workspace hd, never a lookalike or arbitrary role", async () => {
  const identity = service();
  const user = await authenticate(identity, "google", { ...workspace, role: "admin" });
  assert.equal(user.role, "viewer");
  const elevated = await authenticate(identity, "google", {
    ...workspace,
    email: "admin@EXAMPLE.TEST",
  });
  assert.equal(elevated.role, "admin");
  assert.equal(elevated.id, user.id);
  for (const over of [
    { hd: undefined },
    { hd: "other.test" },
    { hd: "example.test.evil" },
    { email_verified: "true" },
    { email_verified: false },
    { email_verified: undefined },
    { email: "member@elsewhere.test" },
    { email: "alias@other@example.test" },
    { email: "admin@example.test", hd: undefined },
    { email: "admin@example.test", email_verified: false },
    { email: "seller@evil-example.test" },
  ])
    await assert.rejects(
      authenticate(identity, "google", { ...workspace, ...over }),
      FleetIdentityDenied,
    );
});

test("issuer-specific group and subject grants, namespaced groups and Basic authentication", async () => {
  const identity = service();
  const pending = await identity.begin("okta");
  const url = new URL(pending.url);
  assert.equal(url.searchParams.get("scope"), "openid profile email groups");
  assert.equal(url.searchParams.get("redirect_uri"), origin + "/auth/callback/okta");
  const user = await identity.finish(
    "okta",
    mock.authorize(pending.url, { groups: ["QA"], email: workspace.email }),
    pending,
  );
  assert.equal(user.role, "operator");
  assert.ok(!user.name.includes(workspace.email));
  assert.match(user.name, /^Account /);
  const req = mock.requests.find((r) => r.url === mock.okta.issuer + "/token")!;
  assert.equal(
    new Headers(req.init.headers).get("authorization"),
    "Basic " + Buffer.from(mock.okta.clientId + ":" + mock.okta.clientSecret).toString("base64"),
  );
  assert.ok(req.init.body instanceof URLSearchParams);
  assert.equal(req.init.body.has("client_secret"), false);
  assert.notEqual((await authenticate(identity, "google", workspace)).id, user.id);
  assert.equal((await authenticate(identity, "okta", { sub: "reviewer-0123" })).role, "reviewer");
  for (const groups of ["QA", ["qa"], ["QA", null], ["QA-admin"], [], undefined]) {
    await assert.rejects(
      authenticate(identity, "okta", { groups, role: "admin" }),
      FleetIdentityDenied,
    );
  }
  const key = "https://example.test/team";
  const custom = createIdentity(
    [{ ...mock.okta, groupsClaim: key, tokenAuthMethod: "client_secret_post" }],
    origin,
    mock.transport,
  );
  assert.equal((await authenticate(custom, "okta", { [key]: ["QA"] })).role, "operator");
  await assert.rejects(authenticate(custom, "okta", { groups: ["QA"] }), FleetIdentityDenied);
});

test("rejects wrong issuer or provider, repeated OAuth fields, and mismatched state before exchanging a code", async () => {
  const identity = service();
  const pending = await identity.begin("google");
  const query = mock.authorize(pending.url, workspace);
  const before = mock.requests.length;
  await assert.rejects(identity.finish("okta", query, pending));
  await assert.rejects(identity.begin("unknown"));
  for (const [key, value] of Object.entries({
    iss: mock.okta.issuer,
    error: "access_denied",
    state: pending.state,
    code: "again",
    id_token: "injected",
    access_token: "injected",
  })) {
    const invalid = new URLSearchParams(query);
    invalid.append(key, value);
    await assert.rejects(identity.finish("google", invalid, pending));
  }
  const other = new URLSearchParams(query);
  other.set("state", "wrong");
  await assert.rejects(identity.finish("google", other, pending));
  assert.equal(mock.requests.length, before);
  await assert.rejects(identity.finish("google", query, { ...pending, verifier: "a".repeat(43) }));
});

test("accepts only signed ID tokens for the precise issuer, audience, unexpired transaction and nonce", async () => {
  const identity = service();
  const now = Math.floor(Date.now() / 1000);
  for (const claims of [
    { aud: "other" },
    { aud: [mock.google.clientId, "other"] },
    { azp: "other" },
    { iss: mock.okta.issuer },
    { exp: now - 1 },
    { exp: undefined },
    { iat: now - 7200 },
    { iat: now + 200 },
    { nbf: now + 200 },
    { sub: "" },
    { sub: "x".repeat(256) },
    { sub: "ab\ncd" },
    { nonce: "not-the-nonce" },
    { nonce: undefined },
  ])
    await assert.rejects(
      authenticate(identity, "google", { ...workspace, ...claims }),
      /sign-in failed/,
    );
  await assert.rejects(authenticate(identity, "google", workspace, "at+jwt"), /sign-in failed/);
  const separate = await identityFixture();
  const badKey = service((url, init) =>
    url.endsWith("/keys") ? separate.transport(url, init) : mock.transport(url, init),
  );
  await assert.rejects(authenticate(badKey, "google", workspace), /sign-in failed/);
});

test("bad metadata and redirects fail closed without reflecting provider errors or retaining a failed discovery", async () => {
  const bad = [
    { issuer: mock.okta.issuer },
    { authorization_endpoint: "http://example.test/auth" },
    { token_endpoint: "https://user@example.test/token" },
    { jwks_uri: "file:///missing" },
    { response_types_supported: ["token"] },
    { code_challenge_methods_supported: ["plain"] },
    { token_endpoint_auth_methods_supported: ["none"] },
    { id_token_signing_alg_values_supported: ["HS256"] },
  ];
  for (const override of bad) {
    const identity = service(async (url, init) =>
      Response.json({ ...(await (await mock.transport(url, init)).json()), ...override }),
    );
    await assert.rejects(identity.begin("google"), /sign-in is unavailable/);
  }
  let requests = 0;
  const identity = service(async (url, init) => {
    requests++;
    if (requests === 1) throw Error("credential-should-not-escape");
    if (requests === 2) return Response.redirect("https://example.test/");
    if (requests === 3) return Response.json({ opaque: "x".repeat(513 * 1024) });
    return mock.transport(url, init);
  });
  for (let n = 0; n < 3; n++)
    await assert.rejects(identity.begin("google"), { message: "Fleet sign-in is unavailable." });
  assert.equal((await authenticate(identity, "google", workspace)).role, "viewer");
});

test("rejects unknown, conflicting and wildcard grants and unsafe configuration before any request", () => {
  const p = mock.google;
  const malformed = [
    [],
    null,
    "text",
    [p, p],
    [{ ...p, id: "../../elsewhere" }],
    [{ ...p, label: "" }],
    [{ ...p, clientSecret: "" }],
    [{ ...p, issuer: "http://example.test" }],
    [{ ...p, issuer: p.issuer + "?a=b" }],
    [{ ...p, groupsClaim: "aud" }],
    [{ ...p, scopes: ["openid extra"] }],
    [{ ...p, defaultRole: "admin" }],
    [{ ...p, rules: [] }],
    [{ ...p, rules: [{ role: "viewer" }] }],
    [{ ...p, rules: [{ role: "admin", domain: "*.example.test" }] }],
    [{ ...p, rules: [{ role: "admin", domain: "example.test", subject: "001" }] }],
    [{ ...p, rules: [{ role: "root", group: "QA" }] }],
  ];
  for (const bad of malformed) assert.throws(() => createIdentity(bad, origin));
  for (const bad of [
    "https://example.test/path",
    "http://qa.example.test",
    "https://user@example.test",
    origin + "/",
  ])
    assert.throws(() => createIdentity([p], bad));
});
