import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import {
  FleetIdentityDenied,
  httpsEndpoint,
  parseProviders,
  principal,
  type FleetProvider,
} from "./identity-policy.js";

export { FleetIdentityDenied, type FleetWebRole } from "./identity-policy.js";

type Transport = (url: string, init: RequestInit) => Promise<Response>;
type Transaction = { state: string; nonce: string; verifier: string };
type Document = Record<string, unknown>;
const timeout = 6000;
const providerTTL = 300_000;
const maxDocument = 512 * 1024;
const challenge = () => randomBytes(32).toString("base64url");
const digest = (value: string) => createHash("sha256").update(value, "ascii").digest("base64url");

function check(test: unknown): asserts test {
  if (!test) throw new Error("Fleet sign-in failed.");
}

function equal(left: unknown, right: string) {
  if (typeof left !== "string" || left.length !== right.length) return false;
  const a = Buffer.from(left),
    b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
}

// Discovery, key material and the code exchange all use bounded HTTPS
// responses. In particular, never forward a client secret on a redirect.
async function document(
  transport: Transport,
  url: string,
  init: RequestInit = {},
): Promise<Document> {
  const headers = new Headers(init.headers);
  headers.set("accept", "application/json, application/jwk-set+json");
  const response = await transport(url, {
    ...init,
    method: init.method ?? "GET",
    headers,
    signal: init.signal ?? AbortSignal.timeout(timeout),
    redirect: "error",
    cache: "no-store",
    credentials: "omit",
  });
  const type = response.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  if (
    response.status !== 200 ||
    response.redirected ||
    !response.body ||
    (type !== "application/json" && type !== "application/jwk-set+json") ||
    Number(response.headers.get("content-length")) > maxDocument
  ) {
    await response.body?.cancel();
    throw new Error("Identity provider request failed.");
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      check(length <= maxDocument);
      chunks.push(value);
    }
  } finally {
    await reader.cancel();
  }
  const raw = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  check(raw && typeof raw === "object" && !Array.isArray(raw));
  return raw;
}

function supports(values: unknown, expected: string) {
  return values === undefined || (Array.isArray(values) && values.includes(expected));
}

async function discover(p: FleetProvider, transport: Transport) {
  const path = p.issuer.replace(/\/$/, "") + "/.well-known/openid-configuration";
  const metadata = await document(transport, path);
  check(
    metadata.issuer === p.issuer &&
      supports(metadata.response_types_supported, "code") &&
      supports(metadata.code_challenge_methods_supported, "S256") &&
      supports(metadata.token_endpoint_auth_methods_supported, p.tokenAuthMethod),
  );
  const algorithms = ["RS256", "ES256", "PS256"].filter((alg) =>
    supports(metadata.id_token_signing_alg_values_supported, alg),
  );
  check(algorithms.length > 0);
  const jwks = createRemoteJWKSet(httpsEndpoint(metadata.jwks_uri), {
    [customFetch]: async (url, init) => Response.json(await document(transport, url, init)),
    cacheMaxAge: providerTTL,
    timeoutDuration: timeout,
  });
  return {
    authorization: httpsEndpoint(metadata.authorization_endpoint).href,
    token: httpsEndpoint(metadata.token_endpoint).href,
    requireIssuer: metadata.authorization_response_iss_parameter_supported === true,
    algorithms,
    jwks,
  };
}

// Basic credentials in OAuth are form-encoded individually before joining.
// https://www.rfc-editor.org/rfc/rfc6749#section-2.3.1
function formCredential(value: string) {
  return new URLSearchParams({ v: value }).toString().slice(2);
}

async function exchange(
  p: FleetProvider,
  transport: Transport,
  endpoint: string,
  redirectUri: string,
  code: string,
  verifier: string,
) {
  const headers = new Headers({ "content-type": "application/x-www-form-urlencoded" });
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    redirect_uri: redirectUri,
    code,
    code_verifier: verifier,
  });
  if (p.tokenAuthMethod === "client_secret_basic") {
    const credentials = formCredential(p.clientId) + ":" + formCredential(p.clientSecret);
    headers.set("authorization", "Basic " + Buffer.from(credentials).toString("base64"));
  } else {
    body.set("client_id", p.clientId);
    body.set("client_secret", p.clientSecret);
  }
  const result = await document(transport, endpoint, { method: "POST", headers, body });
  check(
    !Object.hasOwn(result, "error") &&
      typeof result.id_token === "string" &&
      result.id_token.length <= 65536,
  );
  return result.id_token;
}

function client(p: FleetProvider, origin: string, transport: Transport) {
  // A distinct callback per issuer prevents authorization-server mix-up.
  const redirect = origin + "/auth/callback/" + p.id;
  let cached: { until: number; pending: ReturnType<typeof discover> } | undefined;
  async function configuration() {
    if (!cached || cached.until <= Date.now()) {
      const pending = discover(p, transport);
      cached = { until: Date.now() + providerTTL, pending };
      pending.catch(() => {
        if (cached?.pending === pending) cached = undefined;
      });
    }
    return cached.pending;
  }
  async function begin() {
    const { authorization } = await configuration();
    const url = new URL(authorization);
    const state = p.id + "." + challenge(),
      nonce = challenge(),
      verifier = challenge();
    const params = {
      response_type: "code",
      response_mode: "query",
      client_id: p.clientId,
      redirect_uri: redirect,
      scope: p.scope,
      state,
      nonce,
      code_challenge: digest(verifier),
      code_challenge_method: "S256",
    };
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return { url: url.href, state, nonce, verifier };
  }
  async function finish(params: URLSearchParams, expected: Transaction) {
    // The gateway consumes its one-time, browser-bound transaction before this call.
    check(!params.has("error") && !params.has("id_token") && !params.has("access_token"));
    const codes = params.getAll("code"),
      states = params.getAll("state"),
      issuers = params.getAll("iss");
    const code = codes[0];
    check(
      states.length === 1 &&
        expected.state.startsWith(p.id + ".") &&
        equal(states[0], expected.state),
    );
    check(codes.length === 1 && code && /^[\x21-\x7e]{1,8192}$/.test(code));
    check(issuers.length === 0 || (issuers.length === 1 && issuers[0] === p.issuer));
    check(
      /^[A-Za-z0-9_-]{43}$/.test(expected.nonce) && /^[A-Za-z0-9_-]{43}$/.test(expected.verifier),
    );
    const config = await configuration();
    check(!config.requireIssuer || issuers.length === 1);
    const idToken = await exchange(p, transport, config.token, redirect, code, expected.verifier);
    const { payload, protectedHeader } = await jwtVerify(idToken, config.jwks, {
      algorithms: config.algorithms,
      issuer: p.issuer,
      audience: p.clientId,
      requiredClaims: ["exp", "iat", "sub", "nonce"],
      maxTokenAge: "10m",
    });
    check(protectedHeader.typ?.toLowerCase() !== "at+jwt");
    check(equal(payload.nonce, expected.nonce));
    check(payload.azp === undefined || payload.azp === p.clientId);
    // No other audience is trusted to present an ID token for this deployment.
    check(
      payload.aud === p.clientId ||
        (Array.isArray(payload.aud) && payload.aud.length === 1 && payload.aud[0] === p.clientId),
    );
    return principal(p, payload);
  }
  return { begin, finish };
}

// No production setting can replace the transport, issuer, callback or
// role rules through a request. Tests inject an in-process OIDC issuer here.
export function createIdentity(config: unknown, origin: string, transport: Transport = fetch) {
  const providers = parseProviders(config, origin);
  const clients = new Map(providers.map((p) => [p.id, client(p, origin, transport)]));
  return {
    providers: providers.map(({ id, label }) => ({ id, label })),
    async begin(providerId: string) {
      try {
        const provider = clients.get(providerId);
        check(provider);
        return await provider.begin();
      } catch {
        throw new Error("Fleet sign-in is unavailable.");
      }
    },
    async finish(providerId: string, params: URLSearchParams, expected: Transaction) {
      try {
        const provider = clients.get(providerId);
        check(provider);
        return await provider.finish(params, expected);
      } catch (error) {
        if (error instanceof FleetIdentityDenied) throw error;
        throw new Error("Fleet sign-in failed.");
      }
    },
  };
}
