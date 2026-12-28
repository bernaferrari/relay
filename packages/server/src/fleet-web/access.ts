import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { FleetRole } from "@relay/protocol";
import type { FleetEndpoint } from "../e2e/fleet-service.js";
import { HttpError } from "../http-error.js";
import { createIdentity, FleetIdentityDenied } from "./identity.js";

export type WebConfig = FleetEndpoint & {
  workspace: string;
  origin?: string;
  providers?: unknown;
  sessionMinutes?: number;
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
type User = { name: string; role: FleetRole; provider: string; id: string };
type Session = { user: User; csrf: string; until: number };
type Pending = { state: string; provider: string; verifier: string; nonce: string; until: number };
const token = () => randomBytes(32).toString("base64url");

function records<T extends { until: number }>(limit: number, now: () => number) {
  const data = new Map<string, T>();
  return {
    read(key: string) {
      const item = data.get(key);
      if (item && item.until > now()) return item;
      data.delete(key);
    },
    add(value: T) {
      if (data.size >= limit) for (const [k, v] of data) if (v.until <= now()) data.delete(k);
      if (data.size >= limit) throw new HttpError(503, "Too many active sessions.");
      const key = token();
      data.set(key, value);
      return key;
    },
    remove: (key: string) => data.delete(key),
    clear: () => data.clear(),
  };
}

export function accessControl(
  config: WebConfig,
  origin: string,
  audit: Audit,
  transport?: Parameters<typeof createIdentity>[2],
  now = Date.now,
) {
  const local = config.origin === undefined;
  const auth = local ? undefined : createIdentity(config.providers, origin, transport);
  const sessions = records<Session>(8192, now);
  const signins = records<Pending>(2048, now);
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
    return sessions.read(cookie(req, "session"));
  }
  function issue(req: IncomingMessage, res: ServerResponse, user: User) {
    sessions.remove(cookie(req, "session"));
    const value: Session = {
      user: { ...user, role: config.access === "viewer" ? "viewer" : user.role },
      csrf: token(),
      until: now() + 1000 * ttl,
    };
    set(res, "session", sessions.add(value), ttl);
    return value;
  }
  function view(req: IncomingMessage, res: ServerResponse) {
    const current =
      session(req) ??
      (local
        ? issue(req, res, { id: "local", provider: "local", name: "This Mac", role: "admin" })
        : undefined);
    return {
      workspace: config.workspace,
      local,
      providers: auth?.providers ?? [],
      ...(current && {
        csrf: current.csrf,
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
    sessions.remove(cookie(req, "session"));
    signins.remove(cookie(req, "signin"));
    set(res, "session", "", 0);
    set(res, "signin", "", 0);
    audit({ action: "logout", outcome: "allowed", actor: user.id });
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
        signins.remove(cookie(req, "signin"));
        const key = signins.add({ ...transaction, provider: id, until: now() + 300000 });
        set(res, "signin", key, 300);
        return url;
      }
      const key = cookie(req, "signin");
      const pending = signins.read(key);
      signins.remove(key);
      set(res, "signin", "", 0);
      if (!pending || pending.provider !== id) throw Error();
      const identity = await auth.finish(id, params, pending);
      const { user } = issue(req, res, { ...identity, provider: id });
      audit({ action: "login", outcome: "allowed", provider: id, actor: user.id });
      return "/fleet";
    } catch (error) {
      const denied = error instanceof FleetIdentityDenied;
      audit({ action: "login", outcome: denied ? "denied" : "failed", provider: id });
      return denied ? "/?error=denied" : "/?error=login";
    }
  }
  return {
    session,
    requireSession,
    view,
    logout,
    redirect,
    clear() {
      sessions.clear();
      signins.clear();
    },
  };
}
