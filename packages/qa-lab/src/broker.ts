import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { isVerificationPhoneAlias } from "@relay/protocol/qa-lab";
import { LabError, LabJournal, type LabRole } from "./broker-store.js";

export type LabBrokerOptions = {
  database: string;
  host: string;
  port: number;
  workerTokens: readonly string[];
  backendToken: string;
  receivers: Record<string, { token: string; appHash: string }>;
  now?: () => number;
};

const paths = new Set(
  [
    "claim",
    "renew",
    "release",
    "cancel",
    "consume",
    "reservation",
    "ready",
    "receivers",
    "challenge",
    "receipt",
    "status",
  ].map((name) => "/v1/" + name),
);
const digest = (token: string) => createHash("sha256").update(token).digest("hex");

function credentials(options: LabBrokerOptions) {
  const roles = new Map<string, LabRole>();
  const receivers = new Map<string, string>();
  const add = (token: string, role: LabRole) => {
    if (
      typeof token !== "string" ||
      !/^[a-zA-Z0-9._~+/=-]{32,256}$/.test(token) ||
      roles.has(digest(token))
    )
      throw Error("Provide distinct random bearer tokens of 32–256 characters for every lab role.");
    roles.set(digest(token), role);
  };
  add(options.backendToken, { role: "backend" });
  if (!Array.isArray(options.workerTokens) || !options.workerTokens.length)
    throw Error("Configure at least one lab worker.");
  for (const token of options.workerTokens) {
    if (typeof token !== "string") throw Error("Invalid lab worker token.");
    add(token, { role: "worker", owner: digest(token) });
  }
  for (const [alias, receiver] of Object.entries(options.receivers)) {
    if (
      !isVerificationPhoneAlias(alias) ||
      typeof receiver?.appHash !== "string" ||
      !/^[a-zA-Z0-9+/]{11}$/.test(receiver.appHash)
    )
      throw Error("Each lab receiver needs a public alias and an 11-character app hash.");
    add(receiver.token, { role: "receiver", alias });
    receivers.set(alias, receiver.appHash);
  }
  if (!receivers.size || receivers.size > 64) throw Error("Configure at least one lab receiver.");
  return { receivers, roles };
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  if (
    req.headers["content-encoding"] ||
    req.headersDistinct["content-type"]?.length !== 1 ||
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "")
  )
    throw new LabError(415, "json_required");
  const limit = 4096;
  if (Number(req.headers["content-length"]) > limit) throw new LabError(413, "body_too_large");
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) throw new LabError(413, "body_too_large");
    chunks.push(chunk);
  }
  try {
    const body: unknown = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
    if (body && typeof body === "object" && !Array.isArray(body))
      return body as Record<string, unknown>;
  } catch {
    /* No parser diagnostics leave this service. */
  }
  throw new LabError(400, "invalid_body");
}

function reply(res: ServerResponse, status: number, body: Record<string, unknown>) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...(status >= 400 ? { Connection: "close" } : {}),
  });
  res.end(JSON.stringify(body));
}

/** Bind one broker on a single Mac. All other workers use its HTTPS reverse
 * proxy. The database belongs on the broker's local filesystem. */
export async function startLabBroker(
  options: LabBrokerOptions,
): Promise<{ port: number; close(): Promise<void> }> {
  if (!["127.0.0.1", "::1", "localhost"].includes(options.host))
    throw new Error("Bind the lab broker to loopback behind an HTTPS reverse proxy.");
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65535)
    throw new Error("Choose a valid lab port.");
  const { roles, receivers } = credentials(options);
  const now = options.now ?? Date.now;
  const journal = new LabJournal(options.database, receivers);
  const server = createServer(
    {
      requestTimeout: 10_000,
      headersTimeout: 5_000,
      maxHeaderSize: 8192,
      connectionsCheckingInterval: 2000,
    },
    async (req, res) => {
      try {
        if (req.method === "GET" && req.url === "/health") return reply(res, 200, { ok: true });
        if (req.method !== "POST" || !paths.has(req.url ?? ""))
          throw new LabError(404, "not_found");
        if (req.headers.origin !== undefined) throw new LabError(403, "forbidden");
        const token = /^Bearer ([a-zA-Z0-9._~+/=-]{32,256})$/.exec(
          req.headers.authorization ?? "",
        )?.[1];
        const role = token && roles.get(digest(token));
        if (req.headersDistinct.authorization?.length !== 1 || !role)
          throw new LabError(401, "unauthorized");
        const body = await readBody(req);
        if (req.destroyed && !req.complete) return;
        const response = journal.handle(req.url!, role, body, now);
        reply(res, response.status, response.body);
      } catch (error) {
        if (res.destroyed || res.headersSent) return;
        if (error instanceof LabError) reply(res, error.status, { error: error.message });
        else reply(res, 503, { error: "unavailable" });
      }
    },
  );
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = (error: Error) => reject(error);
      server.once("error", fail);
      server.listen(options.port, options.host, () => {
        server.off("error", fail);
        resolve();
      });
    });
  } catch (error) {
    journal.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === "string") {
    server.close();
    journal.close();
    throw Error("Lab broker failed to listen.");
  }
  // Evict abandoned in-memory fixtures even if the last worker disappeared.
  const timer = setInterval(() => journal.sweep(now), 5000);
  timer.unref();
  let closing: Promise<void> | undefined;
  return {
    port: address.port,
    close() {
      return (closing ??= new Promise<void>((resolve, reject) => {
        clearInterval(timer);
        server.close((error) => {
          journal.close();
          if (error) reject(error);
          else resolve();
        });
        server.closeAllConnections();
      }));
    },
  };
}
