import { createHash, randomUUID } from "node:crypto";
import { generateKeyPair, exportJWK, SignJWT, type JWTPayload } from "jose";

// A fully in-process test issuer. No network listener or production feature flag.
export async function identityFixture() {
  const google = {
    id: "google",
    label: "Google Workspace",
    issuer: "https://accounts.google.com",
    clientId: "google-client",
    clientSecret: "example-google-secret",
    rules: [
      { domain: "example.test", role: "viewer" },
      { email: "admin@example.test", role: "admin" },
    ],
  };
  const okta = {
    id: "okta",
    label: "Okta",
    issuer: "https://identity.example.test/oauth2/default",
    clientId: "okta-client",
    clientSecret: "example-okta-secret",
    scopes: ["groups"],
    rules: [
      { group: "QA", role: "operator" },
      { subject: "reviewer-0123", role: "reviewer" },
    ],
  };
  const providers = [google, okta];
  const keys = await Promise.all(
    providers.map(async (p) => {
      const pair = await generateKeyPair("RS256");
      const jwk = {
        ...(await exportJWK(pair.publicKey)),
        use: "sig",
        alg: "RS256",
        kid: "test-" + p.id,
      };
      return { id: p.id, jwk, privateKey: pair.privateKey };
    }),
  );
  const requests: { url: string; method: string | undefined; init: RequestInit }[] = [];
  const issued = new Map<
    string,
    { providerId: string; redirect: string; challenge: string; claims: JWTPayload; typ: string }
  >();
  function authorize(redirectUrl: string, claims: JWTPayload = {}, typ = "JWT") {
    const url = new URL(redirectUrl);
    const p = providers.find((v) => url.href.startsWith(v.issuer + "/authorize?"));
    if (!p) throw Error("Unknown fixture provider");
    const params = url.searchParams;
    const code = randomUUID();
    if (params.get("client_id") !== p.clientId || params.get("code_challenge_method") !== "S256")
      throw Error("Invalid fixture authorization request");
    const now = Math.floor(Date.now() / 1000);
    issued.set(code, {
      providerId: p.id,
      redirect: params.get("redirect_uri")!,
      challenge: params.get("code_challenge")!,
      typ,
      claims: {
        sub: "001",
        iat: now,
        exp: now + 300,
        iss: p.issuer,
        aud: p.clientId,
        nonce: params.get("nonce"),
        ...claims,
      },
    });
    return new URLSearchParams({ state: params.get("state")!, code });
  }
  async function transport(url: string, init: RequestInit) {
    requests.push({ url, method: init.method, init });
    if (init.redirect !== "error" || !init.signal)
      throw Error("Fixture expected a bounded request");
    for (const p of providers) {
      const { issuer } = p;
      const key = keys.find((key) => key.id === p.id)!;
      if (url === issuer + "/.well-known/openid-configuration")
        return Response.json({
          issuer,
          authorization_endpoint: issuer + "/authorize",
          token_endpoint: issuer + "/token",
          jwks_uri: issuer + "/keys",
          code_challenge_methods_supported: ["S256"],
          response_types_supported: ["code"],
          id_token_signing_alg_values_supported: ["RS256"],
          token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post"],
        });
      if (url === issuer + "/keys") return Response.json({ keys: [key.jwk] });
      if (url !== issuer + "/token") continue;
      if (!(init.body instanceof URLSearchParams)) throw Error("Expected a code exchange form");
      const form = init.body;
      const code = form.get("code")!;
      const entry = issued.get(code);
      issued.delete(code);
      const authorization = new Headers(init.headers).get("authorization");
      const challenge = createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      const authenticated =
        authorization === null
          ? form.get("client_id") === p.clientId && form.get("client_secret") === p.clientSecret
          : authorization ===
            "Basic " + Buffer.from(p.clientId + ":" + p.clientSecret).toString("base64");
      if (
        !authenticated ||
        init.method !== "POST" ||
        entry?.providerId !== p.id ||
        form.get("grant_type") !== "authorization_code" ||
        entry.redirect !== form.get("redirect_uri") ||
        entry.challenge !== challenge
      ) {
        return Response.json({ error: "invalid_grant" }, { status: 400 });
      }
      const token = await new SignJWT(entry.claims)
        .setProtectedHeader({ alg: "RS256", typ: entry.typ, kid: key.jwk.kid })
        .sign(key.privateKey);
      return Response.json({
        access_token: "test-only-access",
        token_type: "Bearer",
        id_token: token,
      });
    }
    throw Error("Unexpected test request");
  }
  return { google, okta, transport, authorize, requests };
}
