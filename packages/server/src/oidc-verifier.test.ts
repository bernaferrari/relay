import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { isVerifiedExternalIdentity, verifyExternalBearerToken } from "./external-identity.js";
import { oidcAccessTokenVerifier, oidcServerOptions } from "./oidc-verifier.js";
import { startServer } from "./index.js";

const config = {
  issuer: "https://issuer.example.test/",
  jwksUri: "https://issuer.example.test/keys",
  clientId: "relay-client",
  audience: "relay-api",
  requiredScope: "relay:access",
  organizationId: "acme",
  subjects: [{ subject: "uid:42", actorKind: "human", projectRoles: { app: "runner" } }],
};
const keys = await generateKeyPair("ES256");
const publicKey = await exportJWK(keys.publicKey);
const now = Math.floor(Date.now() / 1000);
const sign = (claims: Record<string, unknown> = {}, typ = "at+jwt") =>
  new SignJWT({
    iss: config.issuer,
    aud: config.audience,
    sub: "uid:42",
    client_id: config.clientId,
    scope: "openid relay:access",
    iat: now,
    exp: now + 300,
    jti: "token1",
    ...claims,
  })
    .setProtectedHeader({ alg: "ES256", typ, kid: "active" })
    .sign(keys.privateKey);

function verifier() {
  return oidcAccessTokenVerifier(config, async (url, init) => {
    assert.equal(url, config.jwksUri);
    assert.equal(init.redirect, "manual");
    assert.equal(init.method, "GET");
    return Response.json({ keys: [{ ...publicKey, kid: "active" }] });
  });
}

test("signed access tokens use operator grants and never adopt roles from the payload", async () => {
  const bridge = verifier();
  const token = await sign(
    { role: "admin", organizationId: "other", projectRoles: { app: "admin" } },
    "application/at+jwt",
  );
  const result = await verifyExternalBearerToken(bridge, token, now * 1000);
  assert.ok(isVerifiedExternalIdentity(result));
  assert.equal(result.subject, "uid:42");
  assert.equal(result.actorKind, "human");
  assert.equal(result.organizationId, "acme");
  assert.deepEqual({ ...result.projectRoles }, { app: "runner" });
  assert.equal(result.expiresAt, (now + 300) * 1000);
});

test("only signed, unexpired access tokens issued to the configured client and scope are admitted", async () => {
  const bridge = verifier();
  for (const claims of [
    { iss: "https://other.example.test/" },
    { aud: "another-service" },
    { exp: now },
    { exp: undefined },
    { nbf: now + 1 },
    { iat: now + 1 },
    { iat: now - 3601 },
    { scope: "relay:access-dev" },
    { sub: "missing" },
    { client_id: "another" },
    { azp: "another" },
    { jti: "" },
    { cnf: { bound: true } },
  ]) {
    assert.equal(
      await verifyExternalBearerToken(bridge, await sign(claims), now * 1000),
      undefined,
      JSON.stringify(claims),
    );
  }
  assert.equal(await verifyExternalBearerToken(bridge, await sign({}, "JWT")), undefined);
  const outage = oidcAccessTokenVerifier(config, async () => {
    throw new Error("service unavailable");
  });
  assert.equal(await verifyExternalBearerToken(outage, await sign()), undefined);
  const inactive = await generateKeyPair("ES256");
  const rotated = await exportJWK(inactive.publicKey);
  const differentKeys = oidcAccessTokenVerifier(config, async () =>
    Response.json({ keys: [{ ...rotated, kid: "active" }] }),
  );
  assert.equal(await verifyExternalBearerToken(differentKeys, await sign()), undefined);
});

test("standalone configuration is explicit and rejects ambiguous or invalid grants", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-oidc-config-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const path = join(root, "identity.json");
  assert.deepEqual(await oidcServerOptions([]), {});
  await assert.rejects(oidcServerOptions(["--oidc-config"]));
  await assert.rejects(oidcServerOptions(["--oidc-config=" + path]));
  await assert.rejects(oidcServerOptions(["--oidc-config", path, "--oidc-config", path]));
  for (const invalid of [
    { ...config, jwksUri: "http://issuer.example.test/keys" },
    { ...config, issuer: "https://username@issuer.example.test/" },
    { ...config, requiredScope: "" },
    { ...config, subjects: [] },
    { ...config, subjects: [...config.subjects, ...config.subjects] },
    { ...config, subjects: [{ ...config.subjects[0], projectRoles: { app: "owner" } }] },
  ]) {
    await writeFile(path, JSON.stringify(invalid), { mode: 0o600 });
    await assert.rejects(oidcServerOptions(["--oidc-config", path]), /Invalid --oidc-config/);
  }
  await writeFile(path, JSON.stringify(config));
  const options = await oidcServerOptions(["--oidc-config", path]);
  assert.equal(options.requireAuthentication, true);
  assert.ok(options.externalIdentityVerifier);
});

test("standalone authentication on loopback denies anonymous traffic and out-of-scope projects", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "relay-oidc-state-"));
  const previous = {
    RELAY_STATE_DIR: process.env.RELAY_STATE_DIR,
    RELAY_AUTH_TOKEN: process.env.RELAY_AUTH_TOKEN,
    RELAY_REDACTION_MODE: process.env.RELAY_REDACTION_MODE,
  };
  t.after(async () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    await rm(root, { recursive: true, force: true });
  });
  process.env.RELAY_STATE_DIR = root;
  process.env.RELAY_REDACTION_MODE = "on";
  delete process.env.RELAY_AUTH_TOKEN;
  const server = await startServer({
    host: "127.0.0.1",
    port: 0,
    requireAuthentication: true,
    externalIdentityVerifier: verifier(),
  });
  try {
    const url = "http://127.0.0.1:" + server.port + "/health";
    assert.equal((await fetch(url)).status, 401);
    const authorization = "Bearer " + (await sign());
    const response = await fetch(url, { headers: { authorization } });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).access, {
      organizationId: "acme",
      projectId: "app",
      role: "runner",
    });
    assert.equal(
      (await fetch(url, { headers: { authorization, "x-project-id": "elsewhere" } })).status,
      403,
    );
  } finally {
    await server.close();
  }
});
