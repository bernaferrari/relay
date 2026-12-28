import { createServer, type IncomingMessage } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { hostTransport } from "./host-bridge.js";
import { validateHost, type HostCredentials, type HostConfig } from "./host-config.js";
import {
  ensureHost,
  HostError,
  maxPlan,
  maxReport,
  type HostAction,
  type HostSnapshot,
} from "./host-model.js";
import { hostCoordinator, enrollmentDigest } from "./host-queue.js";
import type { HostStorage } from "./host-storage.js";
import { sha } from "./fleet-plan.js";
import type { Slot } from "./host-workers.js";
import type { Receipt } from "./fleet-report.js";

const workers = new Set(["agent", "pair", "begin", "finish", "renew", "abandon", "leave", "poll"]);
const operators = new Set([
  "invite",
  "configure",
  "submit",
  "timing",
  "rerun",
  "cases",
  "inspect",
  "events",
  "review",
  "manifest",
  "evidence",
  "cancel",
  "drain",
  "enable",
  "acknowledge",
  "status",
]);
const large = 4 * Math.ceil(maxReport / 3) + 32768;

async function body(req: IncomingMessage, limit: number) {
  ensureHost(
    req.headers["content-type"] === "application/json" && !req.headers["content-encoding"],
    "Expected plain JSON.",
    415,
  );
  ensureHost(Number(req.headers["content-length"] ?? 0) <= limit, "Body too large.", 413);
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const bytes of req.iterator({ destroyOnReturn: false })) {
    length += bytes.length;
    ensureHost(length <= limit, "Body too large.", 413);
    chunks.push(bytes);
  }
  try {
    const value = JSON.parse(
      new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
    );
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    /* Don't echo submitted JSON. */
  }
  throw new HostError("Malformed coordinator request.", 400);
}

export async function startCoordinator(settings: HostConfig, storage: HostStorage) {
  validateHost(settings);
  const roles = new Map<string, { worker?: string; viewer?: boolean }>();
  roles.set(sha(settings.operator), {});
  roles.set(sha(settings.viewer), { viewer: true });
  for (const worker of settings.workers) roles.set(sha(worker.token), { worker: worker.id });
  const inventory = enrollmentDigest(settings.workers, settings);
  const dispatch = hostCoordinator(
    storage,
    settings.workers.map(({ id, targets, resources }) => ({ id, targets, resources })),
    inventory,
  );
  // Opening a restored backup retires unfinished work before the first poll.
  await dispatch(undefined, { action: "status" });
  const server = createServer(
    {
      headersTimeout: 10000,
      requestTimeout: 30000,
      maxHeaderSize: 8192,
      connectionsCheckingInterval: 2000,
    },
    async (req, res) => {
      function send(status: number, value: unknown) {
        if (res.destroyed || res.headersSent) return;
        res.writeHead(status, {
          "Content-Type": "application/json",
          "X-Content-Type-Options": "nosniff",
          "Cache-Control": "no-store",
          ...(status >= 400 ? { Connection: "close" } : {}),
        });
        res.end(JSON.stringify(value));
      }
      try {
        if (req.method === "GET" && req.url === "/health") {
          ensureHost(
            (await storage.transaction((tx) => tx.get("enrollment"))) === inventory,
            "Stale coordinator.",
            503,
          );
          return send(200, { ok: true });
        }
        const action = /^\/v1\/([a-z]+)$/.exec(req.url ?? "")?.[1];
        ensureHost(
          action && req.method === "POST" && (workers.has(action) || operators.has(action)),
          "Route not found.",
          404,
        );
        ensureHost(req.headers.origin === undefined, "Browser requests are disabled.", 403);
        const token = /^Bearer ([A-Za-z0-9_-]{43,128})$/.exec(req.headers.authorization ?? "")?.[1];
        const role =
          token &&
          (roles.get(sha(token)) ??
            (workers.has(action) ? { worker: "!" as string, viewer: false } : undefined));
        ensureHost(
          token && role && req.headersDistinct.authorization?.length === 1,
          "Invalid coordinator credential.",
          401,
        );
        ensureHost(
          role.worker
            ? workers.has(action)
            : role.viewer
              ? action === "status" || action === "cases"
              : operators.has(action),
          "Wrong coordinator role.",
          403,
        );
        // Reject an unknown or retired credential before accepting a large
        // report. Dispatch checks again atomically in case pairing changed.
        if (action === "finish") {
          const hash = sha(token);
          const authorized = await storage.transaction(async (tx) => {
            for (const id of await tx.keys("worker:")) {
              const slot = JSON.parse((await tx.get(id))!) as Slot;
              if (slot.link ? slot.link === hash : slot.id === role.worker) return true;
            }
            return false;
          });
          ensureHost(authorized, "Invalid worker credential.", 401);
        }
        const request = await body(
          req,
          action === "finish" ? large : action === "submit" ? maxPlan + 4096 : 16384,
        );
        ensureHost(request.action === action, "Action and route differ.");
        if (request.action === "pair")
          ensureHost(
            typeof request.proof === "string" && !roles.has(request.proof),
            "Invalid enrollment.",
            401,
          );
        let payload;
        if (action === "finish") {
          ensureHost(
            typeof request.report === "string" &&
              request.report.length <= large &&
              request.receipt &&
              typeof request.receipt === "object" &&
              Buffer.byteLength(JSON.stringify(request.receipt)) <= 16384,
          );
          const report = Buffer.from(request.report, "base64");
          ensureHost(report.length <= maxReport && report.toString("base64") === request.report);
          payload = { report, receipt: request.receipt };
        }
        const result = await dispatch(
          role.worker,
          request,
          payload,
          role.worker ? sha(token) : undefined,
        );
        send(
          200,
          action === "status" ? { ...result, access: role.viewer ? "viewer" : "operator" } : result,
        );
      } catch (e) {
        if (e instanceof HostError) send(e.status, { error: e.message });
        else send(503, { error: "Coordinator unavailable. Inspect the server journal." });
      }
    },
  );
  server.listen(settings.port, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No coordinator address.");
  return {
    port: address.port,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeIdleConnections();
      }),
  };
}

export type HostRequest = HostAction & { report?: string; receipt?: Receipt };
export type HostCall = <T>(request: HostRequest, signal?: AbortSignal) => Promise<T>;
export function hostClient(input: HostCredentials): HostCall {
  return hostTransport<HostRequest>(input, large);
}

// Never pass an API credential or a worker endpoint to a renderer.
export async function startHostViewer(call: HostCall) {
  const { hostPage } = await import("./host-view.js");
  const path = "/" + randomUUID() + "/";
  const html = hostPage();
  let host = "";
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Referrer-Policy", "no-referrer");
    if (
      req.method !== "GET" ||
      req.headers.host !== host ||
      (req.headers.origin && req.headers.origin !== "http://" + host)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.url === path) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(html);
      return;
    }
    if (req.url !== path + "snapshot") {
      res.writeHead(404).end();
      return;
    }
    try {
      const snapshot = await call<HostSnapshot>({ action: "status" });
      res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(snapshot));
    } catch {
      res.writeHead(503).end();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw Error("No dashboard address.");
  host = "127.0.0.1:" + address.port;
  return { server, url: "http://" + host + path };
}
