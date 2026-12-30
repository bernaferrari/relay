import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, lstat } from "node:fs/promises";
import { join, isAbsolute, extname, resolve } from "node:path";
import {
  fleetInputSchemas,
  fleetAllowed,
  type FleetStatus,
  type FleetRole,
} from "@relay/protocol/fleet";
import { fleetCases, fleetStatus, fleetCommand, fleetEvents } from "../e2e/fleet-service.js";
import { HttpError } from "../http-error.js";
import { accessControl, type WebConfig, type Audit, type WorkspaceLink } from "./access.js";
import { desktopAllowed, desktopGateways, handoff } from "./desktop.js";
import { workspaceTools, validateWorkspaceTools } from "./workspace-tools.js";

export type FleetWebConfig = WebConfig | { workspaces: WebConfig[] };

type Options = {
  config: WebConfig;
  port?: number;
  host?: "127.0.0.1" | "0.0.0.0";
  assets: string;
  transport?: Parameters<typeof accessControl>[3];
  audit?: Audit;
  now?: () => number;
};
const mime: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css",
  ".js": "text/javascript",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};
const invalid = () => new HttpError(400, "Check the requested action.");
const missing = () => new HttpError(404, "Not found.");
function validate({ config: c, host, port }: Options) {
  if (
    !c ||
    Object.keys(c).some(
      (k) =>
        ![
          "workspace",
          "origin",
          "providers",
          "access",
          "credential",
          "sessionMinutes",
          "stateDirectory",
          "auditDays",
          "mediaRoot",
          "desktopGateways",
        ].includes(k),
    ) ||
    typeof c.workspace !== "string" ||
    !c.workspace.trim() ||
    c.workspace.length > 80 ||
    /[\p{Cc}\p{Cs}]/u.test(c.workspace) ||
    !["viewer", "operator"].includes(c.access) ||
    typeof c.credential !== "string" ||
    !isAbsolute(c.credential) ||
    (c.sessionMinutes !== undefined &&
      (!Number.isInteger(c.sessionMinutes) || c.sessionMinutes < 5 || c.sessionMinutes > 480)) ||
    (c.auditDays !== undefined &&
      (!Number.isInteger(c.auditDays) || c.auditDays < 1 || c.auditDays > 365)) ||
    (c.stateDirectory !== undefined &&
      (!c.origin || typeof c.stateDirectory !== "string" || !isAbsolute(c.stateDirectory))) ||
    (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535))
  )
    throw Error("Invalid Fleet web configuration.");
  validateWorkspaceTools(c);
  if (c.origin !== undefined) {
    const url = URL.parse(c.origin);
    if (!url || url.protocol !== "https:" || url.origin !== c.origin || !c.providers)
      throw Error("Hosted Fleet needs a private HTTPS origin and sign-in providers.");
  } else if (c.providers !== undefined || (host && host !== "127.0.0.1")) {
    throw Error("Local Fleet is only available on this computer.");
  }
}

function json(res: ServerResponse, status: number, value: unknown) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(value));
}
async function body(req: IncomingMessage) {
  if (
    !/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(req.headers["content-type"] ?? "") ||
    req.headers["content-encoding"]
  )
    throw invalid();
  let size = 0;
  const parts: Buffer[] = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 8192) throw new HttpError(413, "Request too large.");
    parts.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString()) as unknown;
  } catch {
    throw invalid();
  }
}
function headers(res: ServerResponse) {
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; media-src 'self'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
}
async function asset(res: ServerResponse, path: string, root: string) {
  const file =
    path === "/" || path === "/fleet"
      ? "fleet.html"
      : /^\/(?:relay-icon\.png|relay-theme-preload\.js|assets\/[a-zA-Z0-9_.-]+\.(?:png|svg|woff2?|css|js))$/.test(
            path,
          )
        ? path.slice(1)
        : null;
  if (!file) throw missing();
  const bytes = await readFile(join(root, file)).catch(() => {
    throw missing();
  });
  res.writeHead(200, { "Content-Type": mime[extname(file)]!, "Content-Length": bytes.length });
  res.end(bytes);
}

// Every tab gets the same observation, capped by its own server-side grant.
// A slow client must never delay a coordinator heartbeat or another browser.
function snapshots(config: WebConfig, auth: ReturnType<typeof accessControl>) {
  const clients = new Map<ServerResponse, IncomingMessage>();
  let timer: NodeJS.Timeout | undefined;
  let reading: Promise<FleetStatus> | undefined;
  let generation = 0;
  let publishing: number | undefined;
  function read() {
    if (!reading) {
      const current = generation;
      reading = fleetStatus(config).finally(() => {
        if (current === generation) reading = undefined;
      });
    }
    return reading;
  }
  function restrict(status: FleetStatus, role: FleetRole): FleetStatus {
    if (status.mode === "operator" && role === "viewer")
      return { mode: "viewer", snapshot: status.snapshot };
    return status;
  }
  async function tick() {
    const current = generation;
    if (publishing === current) return;
    publishing = current;
    try {
      await publish(current);
    } catch {
      // A failed session lookup must never leave a stale observer subscribed.
      for (const res of clients.keys()) res.destroy();
    } finally {
      if (current === publishing) publishing = undefined;
    }
  }
  async function publish(current: number) {
    const status = await read().catch(() => null);
    if (current !== generation) return;
    const messages = new Map<string, string>();
    for (const [res, req] of clients) {
      const session = auth.session(req);
      if (!session) {
        res.end("event: expired\ndata: {}\n\n");
        clients.delete(res);
        continue;
      }
      if (res.writableNeedDrain) {
        res.destroy();
        clients.delete(res);
        continue;
      }
      const key = session.user.role;
      if (!messages.has(key))
        messages.set(
          key,
          status
            ? "data: " + JSON.stringify(restrict(status, session.user.role)) + "\n\n"
            : "event: offline\ndata: {}\n\n",
        );
      res.write(messages.get(key)!);
    }
  }
  return {
    async status(role: FleetRole) {
      return restrict(await read(), role);
    },
    stream(req: IncomingMessage, res: ServerResponse) {
      if (clients.size >= 512) throw new HttpError(503, "Too many active streams.");
      res.writeHead(200, { "Content-Type": "text/event-stream", "X-Accel-Buffering": "no" });
      res.write("retry: 4000\n\n");
      clients.set(res, req);
      res.once("close", () => {
        clients.delete(res);
        if (!clients.size) {
          clearInterval(timer);
          timer = undefined;
        }
      });
      if (!timer) {
        timer = setInterval(() => void tick(), 2500);
        timer.unref();
      }
    },
    refresh() {
      generation++;
      reading = undefined;
      if (clients.size) void tick();
    },
    close() {
      clearInterval(timer);
      for (const res of clients.keys()) res.end();
      clients.clear();
    },
  };
}

function routes(options: Options, origin: string, workspaces?: WorkspaceLink[]) {
  const { config, assets, transport, now } = options;
  const sink: Audit =
    options.audit ??
    ((entry) =>
      console.info(
        JSON.stringify({
          at: new Date().toISOString(),
          service: "fleet-web",
          workspace: config.workspace,
          ...entry,
        }),
      ));
  const hosts = new Set(
    [origin, ...(workspaces ?? []).map((w) => w.origin)].map((o) => new URL(o).hostname),
  );
  const destinations = desktopGateways(config, hosts);
  const auth = accessControl(config, origin, sink, transport, now, workspaces);
  const { audit } = auth;
  const live = snapshots(config, auth);
  const expectedHost = new URL(origin).host;
  async function dispatch(req: IncomingMessage, res: ServerResponse) {
    headers(res);
    if (req.headersDistinct.host?.length !== 1 || req.headers.host !== expectedHost)
      throw new HttpError(421, "Wrong Fleet host.");
    const input = req.url;
    if (!input?.startsWith("/") || input.startsWith("//") || input.includes("\\")) throw invalid();
    const url = new URL(input, origin);
    if (url.origin !== origin) throw invalid();
    const { pathname: path, searchParams: params } = url;
    const get = req.method === "GET",
      post = req.method === "POST";
    if (!get && !post) throw new HttpError(405, "Method not allowed.");
    if (get && path === "/health") return json(res, 200, { ok: true });
    const login = /^\/auth\/(login|callback)\/([a-z][a-z0-9_-]{0,47})$/.exec(path);
    if (get && login) {
      const target = await auth.redirect(req, res, login[1]!, login[2]!, params);
      res.writeHead(303, { Location: target });
      res.end();
      return;
    }
    if (!path.startsWith("/api/") && path !== "/auth/logout") {
      if (!get) throw missing();
      return asset(res, path, assets);
    }
    if (
      (req.headers.origin !== undefined && req.headers.origin !== origin) ||
      (req.headers["sec-fetch-site"] !== undefined &&
        !["same-origin", "none"].includes(String(req.headers["sec-fetch-site"])))
    )
      throw new HttpError(403, "Open the Fleet website directly.");
    if (get && path === "/api/session") {
      const view = auth.view(req, res);
      const current = destinations.size ? auth.session(req) : undefined;
      return json(
        res,
        200,
        current && desktopAllowed(current.user)
          ? { ...view, desktopWorkers: [...destinations.keys()] }
          : view,
      );
    }
    if (post && path === "/auth/logout") {
      auth.logout(req, res);
      live.refresh();
      return json(res, 200, { ok: true });
    }
    const requireSession = () => auth.requireSession(req);
    const { user } = requireSession();
    // A coordinator response can arrive after logout or session revocation.
    function sendResult(value: unknown) {
      requireSession();
      return json(res, 200, value);
    }
    if (post && path === "/api/desktop" && destinations.size) {
      if (url.search) throw invalid();
      return sendResult(
        await handoff(config, destinations, user, await body(req), requireSession, audit),
      );
    }
    if (get && path === "/api/audit") return json(res, 200, auth.history(user, params));
    if (post && path === "/api/revoke") {
      if (url.search) throw invalid();
      const target = await body(req);
      const result = auth.revoke(requireSession().user, target);
      live.refresh();
      return json(res, 200, result);
    }
    if (get && path === "/api/status") return sendResult(await live.status(user.role));
    if (get && path === "/api/live") return live.stream(req, res);
    if (get && path === "/api/cases") {
      const id = params.get("jobId") ?? "",
        hash = params.get("digest") ?? "",
        index = Number(params.get("index"));
      if (
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(id) ||
        !/^[a-f0-9]{64}$/.test(hash) ||
        !Number.isSafeInteger(index) ||
        index < 1 ||
        index > 128
      )
        throw invalid();
      return sendResult(await fleetCases(config, id, index, hash));
    }
    if (get && path === "/api/events") {
      if (!user.permissions.includes("events"))
        throw new HttpError(403, "Run activity access is required.");
      const query = fleetInputSchemas["e2e.fleet.events"].safeParse(Object.fromEntries(params));
      if (!query.success) throw invalid();
      return sendResult(await fleetEvents(query.data.jobId, config));
    }
    if (post && path === "/api/command") {
      if (url.search) throw invalid();
      const parsed = fleetInputSchemas["e2e.fleet.command"].safeParse(await body(req));
      if (!parsed.success) throw invalid();
      // A browser can be signed out while an incoming request is streaming.
      requireSession();
      const { command } = parsed.data;
      const action = command.action === "review" ? command.decision : command.action;
      const fields = {
        actor: user.id,
        provider: user.provider,
        action,
        resource: "worker" in command ? command.worker : command.jobId,
      };
      try {
        if (
          config.access !== "operator" ||
          !fleetAllowed(user.role, command.action) ||
          !user.permissions.includes(action)
        )
          throw new HttpError(403, "Insufficient Fleet permissions.");
        const result = await fleetCommand(command, config, requireSession);
        audit({ ...fields, outcome: "allowed", jobId: result.jobId });
        live.refresh();
        return json(res, 200, result);
      } catch (e) {
        audit({
          ...fields,
          outcome: e instanceof HttpError && [401, 403].includes(e.status) ? "denied" : "failed",
        });
        throw e;
      }
    }
    if (
      await workspaceTools({
        req,
        res,
        config,
        url,
        user,
        audit,
        refresh: () => live.refresh(),
        requireSession,
      })
    )
      return;
    throw missing();
  }
  return {
    close() {
      live.close();
      auth.clear();
    },
    handle(req: IncomingMessage, res: ServerResponse) {
      void dispatch(req, res).catch((e) => {
        if (res.destroyed || res.headersSent) {
          res.destroy();
          return;
        }
        if (e instanceof HttpError) json(res, e.status, { error: e.message });
        else json(res, 500, { error: "Fleet is unavailable." });
      });
    },
  };
}

function workspaceConfigs({
  config,
  ...common
}: Omit<Options, "config"> & { config: FleetWebConfig }) {
  const multi = "workspaces" in config;
  if (
    multi &&
    (Object.keys(config).length !== 1 ||
      !Array.isArray(config.workspaces) ||
      config.workspaces.length < 1 ||
      config.workspaces.length > 32)
  )
    throw Error("Configure 1 to 32 hosted workspaces.");
  const list = multi ? config.workspaces : [config];
  const seen = new Set<string>();
  function unique(key: string) {
    if (seen.has(key))
      throw Error("Each Fleet workspace needs its own name, hostname, storage and credentials.");
    seen.add(key);
  }
  for (const workspace of list) {
    validate({ ...common, config: workspace });
    if (multi) {
      if (!workspace.origin)
        throw Error("Each workspace needs sign-in and a dedicated HTTPS origin.");
      // Cookies are scoped by hostname. Two different ports would share them.
      unique("host:" + new URL(workspace.origin).hostname);
      unique("label:" + workspace.workspace.trim().toLowerCase());
      unique("credential:" + resolve(workspace.credential));
      if (workspace.stateDirectory) unique("dir:" + resolve(workspace.stateDirectory));
      if (workspace.mediaRoot) unique("dir:" + resolve(workspace.mediaRoot));
    }
  }
  return list;
}

export async function startFleetWeb(options: Omit<Options, "config"> & { config: FleetWebConfig }) {
  const configs = workspaceConfigs(options);
  if (!(await lstat(join(options.assets, "fleet.html"))).isFile())
    throw Error("Build the Fleet website first.");
  const handlers = new Map<string, ReturnType<typeof routes>>();
  const server = createServer(
    { headersTimeout: 10000, requestTimeout: 15000, maxHeaderSize: 16384 },
    (req, res) => {
      const handler = handlers.get(req.headers.host ?? "");
      if (!handler) {
        headers(res);
        return json(res, 421, { error: "Wrong Fleet host." });
      }
      handler.handle(req, res);
    },
  );
  server.listen(options.port ?? 8791, options.host ?? "127.0.0.1");
  await once(server, "listening");
  let closing: Promise<void> | undefined;
  async function stop() {
    const done = once(server, "close");
    server.close();
    for (const handler of handlers.values()) handler.close();
    handlers.clear();
    server.closeAllConnections();
    await done;
  }
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Fleet could not listen.");
    const links = configs.map((c) => ({
      workspace: c.workspace,
      origin: c.origin ?? "http://127.0.0.1:" + address.port,
    }));
    configs.forEach((config, i) => {
      const { origin } = links[i]!;
      handlers.set(
        new URL(origin).host,
        routes({ ...options, config }, origin, links.length > 1 ? links : undefined),
      );
    });
    return {
      origin: links[0]!.origin,
      origins: links.map((link) => link.origin),
      port: address.port,
      close() {
        return (closing ??= stop());
      },
    };
  } catch (error) {
    await stop();
    throw error;
  }
}
