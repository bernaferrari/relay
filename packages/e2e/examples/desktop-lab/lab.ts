import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { startLabBroker } from "@relay/qa-lab/broker";

const token = () => randomBytes(32).toString("hex");
const alias = "lab-west";

/** Single-run staging backend. The app has no broker credentials, and it
 * only learns whether a submitted value was accepted. No SMS leaves this Mac. */
export async function startDesktopLab() {
  const page = await readFile(new URL("./desktop.html", import.meta.url));
  const backendToken = token();
  const receiverToken = token();
  const workerToken = token();
  const broker = await startLabBroker({
    host: "127.0.0.1",
    port: 0,
    database: ":memory:",
    backendToken,
    workerTokens: [workerToken],
    receivers: { [alias]: { token: receiverToken, appHash: "abcdefgh+/0" } },
  });
  const url = `http://127.0.0.1:${broker.port}`;
  async function post(
    action: "ready" | "reservation" | "challenge" | "receipt",
    bearer: string,
    body: object,
  ) {
    const response = await fetch(url + "/v1/" + action, {
      method: "POST",
      headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5_000),
      redirect: "error",
    });
    if (!response.ok) throw Error("Lab request failed.");
    return (await response.json()) as Record<string, unknown>;
  }

  // This simulates the receipt sent by a dedicated lab phone. Its payload
  // contains the random delivery nonce only, never the synthetic code.
  async function receipt(nonce: string) {
    await post("receipt", receiverToken, { alias, nonce });
  }

  await post("ready", receiverToken, { alias });
  let requested = false;
  let pending: { fixture: string; expiresAt: number } | undefined;
  const path = "/" + token() + "/";
  let origin: string;
  const app = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      if (req.method === "GET" && req.url === path) {
        return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(page);
      }
      if (req.method !== "POST" || req.headers.origin !== origin) return res.writeHead(403).end();
      if (req.url === path + "request" && !requested) {
        requested = true;
        const { reservationId } = await post("reservation", backendToken, { alias });
        const { code, expiresAt, message } = await post("challenge", backendToken, {
          reservationId,
          alias,
          requestId: randomUUID(),
        });
        const nonce = typeof message === "string" && message.split(" ")[4];
        if (
          typeof code !== "string" ||
          !/^\d{6}$/.test(code) ||
          typeof expiresAt !== "number" ||
          !nonce ||
          !/^[a-f0-9]{32}$/.test(nonce)
        )
          return res.writeHead(502).end();
        await receipt(nonce);
        pending = { fixture: code, expiresAt };
        return res.writeHead(204).end();
      }
      if (req.url === path + "verify" && pending) {
        const challenge = pending;
        pending = undefined;
        if (req.headers["content-length"] !== "6") return res.writeHead(400).end();
        let attempt = "";
        for await (const chunk of req) attempt += chunk;
        const accepted = Date.now() < challenge.expiresAt && attempt === challenge.fixture;
        return res.writeHead(accepted ? 204 : 401).end();
      }
      return res.writeHead(409).end();
    } catch {
      return res.writeHead(503).end();
    }
  });
  async function close() {
    app.close();
    app.closeAllConnections();
    await broker.close();
  }
  try {
    app.listen(0, "127.0.0.1");
    await once(app, "listening");
    const address = app.address();
    if (!address || typeof address === "string") throw Error("Expected a loopback port.");
    origin = "http://127.0.0.1:" + address.port;
    return { alias, desktopUrl: origin + path, worker: { url, token: workerToken }, close };
  } catch (error) {
    await close();
    throw error;
  }
}
