import type { IncomingMessage, ServerResponse } from "node:http";
import type { FleetRole } from "@relay/protocol";
import type { FleetEndpoint } from "../e2e/fleet-service.js";
import { HttpError } from "../http-error.js";
import { createIdentity, FleetIdentityDenied } from "./identity.js";
import { permissionsFor } from "./identity-policy.js";
import { webState } from "./state.js";

export type WebConfig = FleetEndpoint & {
  workspace: string;
  origin?: string;
  providers?: unknown;
  sessionMinutes?: number;
  stateDirectory?: string;
  auditDays?: number;
  mediaRoot?: string;
  desktopGateways?: { worker: string; url: string }[];
};
export type AuditEntry = {
  action: string;
  outcome: "allowed" | "denied" | "failed";
  actor?: string;
  provider?: string;
  resource?: string;
  jobId?: string;
};
export type Audit = (entry: AuditEntry) => void;
export type User = {
  name: string;
  role: FleetRole;
  provider: string;
  id: string;
  permissions: string[];
};
export type WorkspaceLink = { workspace: string; origin: string };

export function accessControl(
  config: WebConfig,
  origin: string,
  sink: Audit,
  transport?: Parameters<typeof createIdentity>[2],
  now = Date.now,
  workspaces?: WorkspaceLink[],
) {
  const local = config.origin === undefined;
  const auth = local ? undefined : createIdentity(config.providers, origin, transport);
  const store = webState(config, origin, now);
  function audit(entry: AuditEntry) {
    store.log(entry);
    sink(entry);
  }
  const ttl = (config.sessionMinutes ?? 480) * 60;
  // Different local instances on the same machine must not share sign-in state.
  const prefix = local ? "relay-" + new URL(origin).port + "-" : "__Host-relay-";
  function cookie(req: IncomingMessage, name: string) {
    const key = prefix + name + "=";
    const entries = (req.headers.cookie ?? "")
      .split(";")
      .map((pair) => pair.trim())
      .filter((pair) => pair.startsWith(key));
    return entries.length === 1 ? entries[0]!.slice(key.length) : "";
  }
  function set(res: ServerResponse, name: string, value: string, seconds: number) {
    res.appendHeader(
      "Set-Cookie",
      prefix +
        name +
        "=" +
        value +
        "; Path=/; HttpOnly; SameSite=Lax; Max-Age=" +
        seconds +
        (local ? "" : "; Secure"),
    );
  }
  function session(req: IncomingMessage) {
    return store.session(cookie(req, "session"));
  }
  function issue(req: IncomingMessage, res: ServerResponse, user: User) {
    const capped =
      config.access === "viewer" ? { ...user, role: "viewer" as const, permissions: [] } : user;
    const event: AuditEntry | undefined = local
      ? undefined
      : { action: "login", outcome: "allowed", provider: user.provider, actor: user.id };
    const issued = store.issue(
      cookie(req, "session"),
      { user: capped, until: now() + 1000 * ttl },
      event,
    );
    if (event) sink(event);
    set(res, "session", issued.token, ttl);
    return issued.session;
  }
  function view(req: IncomingMessage, res: ServerResponse) {
    const current =
      session(req) ??
      (local
        ? issue(req, res, {
            id: "local",
            provider: "local",
            name: "This Mac",
            role: "admin",
            permissions: permissionsFor("admin").filter((p) => p !== "revoke"),
          })
        : undefined);
    return {
      workspace: config.workspace,
      local,
      providers: auth?.providers ?? [],
      ...(current && {
        csrf: current.csrf,
        permissions: current.user.permissions,
        persistent: !!config.stateDirectory,
        workspaces,
        expiresAt: current.until,
        expiresInMs: Math.max(0, current.until - now()),
        user: { name: current.user.name, role: current.user.role, provider: current.user.provider },
      }),
    };
  }
  function requireSession(req: IncomingMessage) {
    const current = session(req);
    if (!current) throw new HttpError(401, "Sign in to Fleet.");
    if (
      req.method === "POST" &&
      (req.headers.origin !== origin || req.headers["x-relay-csrf"] !== current.csrf)
    )
      throw new HttpError(403, "Refresh your session.");
    return current;
  }
  function logout(req: IncomingMessage, res: ServerResponse) {
    const { user } = requireSession(req);
    const event: AuditEntry = { action: "logout", outcome: "allowed", actor: user.id };
    store.logout(cookie(req, "session"), cookie(req, "signin"), event);
    set(res, "session", "", 0);
    set(res, "signin", "", 0);
    sink(event);
  }
  async function redirect(
    req: IncomingMessage,
    res: ServerResponse,
    operation: string,
    id: string,
    params: URLSearchParams,
  ) {
    if (!auth || !auth.providers.some((p) => p.id === id))
      throw new HttpError(404, "Unknown sign-in provider.");
    try {
      if (operation === "login") {
        const { url, ...transaction } = await auth.begin(id);
        const key = store.begin(cookie(req, "signin"), {
          ...transaction,
          provider: id,
          until: now() + 300000,
        });
        set(res, "signin", key, 300);
        return url;
      }
      const key = cookie(req, "signin");
      const pending = store.consume(key);
      set(res, "signin", "", 0);
      if (!pending || pending.provider !== id) throw Error();
      const identity = await auth.finish(id, params, pending);
      issue(req, res, { ...identity, provider: id });
      return "/fleet";
    } catch (error) {
      const denied = error instanceof FleetIdentityDenied;
      audit({ action: "login", outcome: denied ? "denied" : "failed", provider: id });
      return denied ? "/?error=denied" : "/?error=login";
    }
  }
  function revoke(user: User, body: unknown) {
    if (!user.permissions.includes("revoke") || local) {
      audit({ action: "revoke", actor: user.id, provider: user.provider, outcome: "denied" });
      throw new HttpError(403, "Session management access is required.");
    }
    if (
      !body ||
      typeof body !== "object" ||
      Object.keys(body).length !== 1 ||
      !("actor" in body) ||
      typeof body.actor !== "string" ||
      !/^oidc-[0-9a-f]{64}$/.test(body.actor) ||
      body.actor === user.id
    )
      throw new HttpError(400, "Select a different signed-in account.");
    const event: AuditEntry = {
      action: "revoke",
      actor: user.id,
      provider: user.provider,
      resource: body.actor,
      outcome: "allowed",
    };
    const revoked = store.revoke(body.actor, event);
    sink(event);
    return { ok: true, revoked };
  }
  function history(user: User, params: URLSearchParams) {
    if (!user.permissions.includes("audit")) {
      audit({ action: "audit", actor: user.id, provider: user.provider, outcome: "denied" });
      throw new HttpError(403, "Audit access is required.");
    }
    return store.search(params, user.id);
  }
  return {
    session,
    history,
    revoke,
    audit,
    requireSession,
    view,
    logout,
    redirect,
    clear: store.close,
  };
}
