import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, request, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import type { JWTPayload } from "jose";
import type { AuditEntry } from "./access.js";
import { startFleetWeb, type FleetWebConfig } from "./gateway.js";
import { identityFixture } from "./identity-fixture.test-helper.js";

export const origin = "https://qa.example.test";
export const admin = { email: "admin@example.test", email_verified: true, hd: "example.test" };
export const mock = await identityFixture();

type Reply = { status: number; headers: IncomingHttpHeaders; body: string };
export function cookie(reply: Reply, kind: "signin" | "session") {
  const value = reply.headers["set-cookie"]?.find((c) =>
    c.startsWith("__Host-relay-" + kind + "="),
  );
  assert.ok(value);
  for (const marker of ["; Path=/", "; HttpOnly", "; Secure", "; SameSite=Lax"])
    assert.ok(value.includes(marker));
  assert.doesNotMatch(value, /; Domain=/i);
  return value.split(";")[0]!;
}

export async function gateway(
  t: TestContext,
  options: {
    config?: FleetWebConfig;
    access?: "viewer" | "operator";
    credential?: string;
    workspace?: string;
    origin?: string;
  } = {},
) {
  const publicOrigin = options.origin ?? origin;
  const assets = await mkdtemp(join(tmpdir(), "fleet-login-"));
  t.after(() => rm(assets, { recursive: true, force: true }));
  await writeFile(join(assets, "fleet.html"), "<!doctype html><title>Fleet</title>");
  let now = Date.now();
  const audit: AuditEntry[] = [];
  const server = await startFleetWeb({
    config: options.config ?? {
      origin: publicOrigin,
      workspace: options.workspace ?? "QA",
      providers: [mock.google, mock.okta],
      access: options.access ?? "operator",
      credential: options.credential ?? "/not-read-at-login.json",
      sessionMinutes: 5,
    },
    port: 0,
    assets,
    transport: mock.transport,
    now: () => now,
    audit: (entry) => audit.push(entry),
  });
  t.after(() => server.close());
  // Exercise the exact public Host a private TLS terminator forwards.
  function send(
    path: string,
    sessionCookie = "",
    extra: Record<string, string> = {},
    method = "GET",
    payload?: string,
  ): Promise<Reply> {
    return new Promise((resolve, reject) => {
      const req = request(
        {
          hostname: "127.0.0.1",
          port: server.port,
          path,
          method,
          headers: {
            host: new URL(publicOrigin).host,
            ...(sessionCookie ? { cookie: sessionCookie } : {}),
            ...extra,
          },
        },
        (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => (body += chunk));
          res.on("error", reject);
          res.on("end", () => resolve({ headers: res.headers, status: res.statusCode!, body }));
        },
      );
      req.setTimeout(10000, () => req.destroy(Error("Fleet login request timed out.")));
      req.on("error", reject);
      req.end(payload);
    });
  }
  async function begin(provider: string, claims: JWTPayload = admin, oldCookie = "") {
    const login = await send("/auth/login/" + provider, oldCookie);
    assert.equal(login.status, 303);
    assert.equal(login.headers["referrer-policy"], "no-referrer");
    assert.match(login.headers["cache-control"] ?? "", /no-store/);
    const redirect = login.headers.location!;
    const callback = mock.authorize(redirect, claims);
    return {
      callback: "/auth/callback/" + provider + "?" + callback,
      signin: cookie(login, "signin"),
      redirect,
    };
  }
  async function signIn(provider: string, claims: JWTPayload = admin, oldCookie = "") {
    const tx = await begin(provider, claims, oldCookie);
    const response = await send(tx.callback, [tx.signin, oldCookie].filter(Boolean).join("; "));
    assert.equal(response.status, 303);
    assert.equal(response.headers.location, "/fleet");
    assert.equal(cookie(response, "signin"), "__Host-relay-signin=");
    return cookie(response, "session");
  }
  async function session(value = "") {
    const res = await send("/api/session", value);
    assert.equal(res.status, 200);
    assert.match(res.headers["cache-control"] ?? "", /no-store/);
    assert.doesNotMatch(
      res.body,
      /example-google-secret|example-okta-secret|test-only-access|not-read-at-login|id_token|oidc-[0-9a-f]{64}/,
    );
    return JSON.parse(res.body);
  }
  return {
    port: server.port,
    send,
    close: server.close,
    begin,
    session,
    signIn,
    audit,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

// A real loopback client/server pair verifies the gateway only forwards its own bearer token.
export async function coordinatorFor(t: TestContext, responses: Record<string, unknown>) {
  const dir = await mkdtemp(join(tmpdir(), "fleet-permissions-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const token = randomBytes(32).toString("base64url");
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
  return { dir, token, url, credential, calls };
}
