import {
  desktopGatewaysSchema,
  desktopHandoffRequest,
  desktopReadiness,
} from "@relay/protocol/fleet";
import { connection } from "../e2e/fleet-service.js";
import { HttpError } from "../http-error.js";
import type { Audit, User, WebConfig } from "./access.js";

// No URL from the worker or browser participates in this lookup. Only an
// administrator can configure a fixed, per-workspace destination at startup.
export function desktopGateways(config: WebConfig, hosts: Set<string>) {
  if (config.desktopGateways === undefined) return new Map<string, string>();
  const parsed = desktopGatewaysSchema.safeParse(config.desktopGateways);
  if (!config.origin || config.access !== "operator" || !parsed.success)
    throw Error("Desktop gateways require an operator workspace with SSO and static HTTPS URLs.");
  const links = new Map<string, string>();
  const destinations = new Set<string>();
  for (const { worker, url } of parsed.data) {
    const target = new URL(url);
    if (links.has(worker) || destinations.has(target.href) || hosts.has(target.hostname))
      throw Error("Choose a unique desktop gateway on a separate host for each worker.");
    links.set(worker, url);
    destinations.add(target.href);
  }
  return links;
}

export function desktopAllowed(user: User) {
  return (
    (user.role === "operator" || user.role === "admin") && user.permissions.includes("desktop")
  );
}

export async function handoff(
  config: WebConfig,
  destinations: ReadonlyMap<string, string>,
  user: User,
  input: unknown,
  requireSession: () => void,
  audit: Audit,
) {
  const parsed = desktopHandoffRequest.safeParse(input);
  const fields = {
    actor: user.id,
    provider: user.provider,
    action: "desktop",
    resource:
      parsed.success && destinations.has(parsed.data.worker) ? parsed.data.worker : undefined,
  };
  try {
    requireSession();
    if (config.access !== "operator" || !desktopAllowed(user))
      throw new HttpError(403, "Desktop access is unavailable.");
    if (!parsed.success) throw new HttpError(400, "Select one paused worker.");
    const { worker, revision } = parsed.data;
    const url = destinations.get(worker);
    if (!url) throw new HttpError(403, "Desktop access is unavailable.");
    // Never reuse the stream's cached view. Recheck session expiry after the
    // coordinator round trip and commit the audit entry before returning a URL.
    const current = await connection(config);
    requireSession();
    if (current?.mode !== "operator") throw new HttpError(403, "Desktop access is unavailable.");
    const matches = current.snapshot.workers.filter((w) => w.id === worker);
    if (
      matches.length !== 1 ||
      matches[0]?.controlRevision !== revision ||
      desktopReadiness(matches[0], current.snapshot) !== "ready"
    )
      throw new HttpError(409, "The worker changed. Check its state and try again.");
    audit({ ...fields, outcome: "allowed" });
    return { url };
  } catch (error) {
    audit({
      ...fields,
      outcome:
        error instanceof HttpError && [401, 403].includes(error.status) ? "denied" : "failed",
    });
    throw error;
  }
}
