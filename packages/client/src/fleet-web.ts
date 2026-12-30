import {
  desktopHandoffReply,
  fleetOutputSchemas,
  inspectionSchema,
  inviteSchema,
  type FleetChange,
  type FleetFocus,
  fleetCaseResultsSchema,
  type FleetCommand,
  type FleetRole,
  type FleetStatus,
} from "@relay/protocol/fleet";

export type FleetSession = {
  workspace: string;
  local: boolean;
  providers: { id: string; label: string }[];
  user?: { name: string; role: FleetRole; provider: string };
  expiresAt?: number;
  expiresInMs?: number;
  csrf?: string;
  permissions?: string[];
  desktopWorkers?: string[];
  persistent?: boolean;
  workspaces?: { workspace: string; origin: string }[];
};

// This client only talks to the dedicated same-origin web service. There
// are no desktop tokens, arbitrary URLs or generic operation dispatch.
async function web(path: string, opts?: { csrf: string; payload?: unknown }, expired?: () => void) {
  const response = await fetch(path, {
    method: opts ? "POST" : "GET",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: opts ? { "Content-Type": "application/json", "X-Relay-CSRF": opts.csrf } : {},
    body: opts?.payload ? JSON.stringify(opts.payload) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  if (response.status === 401) expired?.();
  if (!response.ok) throw Error("Fleet request failed.");
  return response.json() as Promise<unknown>;
}

export const fleetSession = async () => (await web("/api/session")) as FleetSession;
export const signOutOfFleet = async (csrf: string) => {
  await web("/auth/logout", { csrf });
};
export type FleetAuditEntry = {
  id: number;
  at: number;
  action: string;
  outcome: "allowed" | "denied" | "failed";
  actor?: string;
  provider?: string;
  resource?: string;
  jobId?: string;
  self: boolean;
};
export async function fleetAudit(params: { q?: string; outcome?: string; before?: number }) {
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params))
    if (value !== undefined && value !== "") q.set(key, String(value));
  return (await web("/api/audit?" + q)) as { entries: FleetAuditEntry[]; next?: number };
}
export async function revokeFleetSessions(csrf: string, actor: string) {
  return (await web("/api/revoke", { csrf, payload: { actor } })) as { ok: true; revoked: number };
}
function focusQuery(focus: FleetFocus) {
  return new URLSearchParams({ ...focus, index: String(focus.index) });
}
export function fleetMediaUrl(focus: FleetFocus, hash: string) {
  return "/api/media?" + focusQuery(focus) + "&asset=" + encodeURIComponent(hash);
}
export function fleetWebClient(session: FleetSession, expired: () => void) {
  const csrf = session.csrf;
  if (!session.user || !csrf) throw Error("Sign in to Fleet.");
  return {
    webRole: session.user.role,
    permissions: session.permissions ?? [],
    desktop:
      !session.local &&
      session.desktopWorkers?.length &&
      session.permissions?.includes("desktop") &&
      (session.user.role === "operator" || session.user.role === "admin")
        ? {
            workers: session.desktopWorkers,
            request: async (worker: string, revision: number) => {
              const reply = await web(
                "/api/desktop",
                { csrf, payload: { worker, revision } },
                expired,
              );
              return desktopHandoffReply.parse(reply).url;
            },
          }
        : undefined,
    inspect: session.permissions?.includes("investigate")
      ? async (focus: FleetFocus) =>
          inspectionSchema.parse(await web("/api/inspect?" + focusQuery(focus), undefined, expired))
      : undefined,
    manage: session.permissions?.includes("configure")
      ? async (payload: FleetChange) => {
          const reply = await web("/api/workers", { csrf, payload }, expired);
          return payload.action === "invite" ? inviteSchema.parse(reply) : undefined;
        }
      : undefined,
    status: async () =>
      fleetOutputSchemas["e2e.fleet.status"].parse(await web("/api/status", undefined, expired)),
    events: async (jobId?: string) =>
      fleetOutputSchemas["e2e.fleet.events"].parse(
        await web(
          "/api/events" + (jobId ? "?" + new URLSearchParams({ jobId }) : ""),
          undefined,
          expired,
        ),
      ),
    cases: async (jobId: string, index: number, digest: string) =>
      fleetCaseResultsSchema.parse(
        await web(
          "/api/cases?" + new URLSearchParams({ jobId, index: String(index), digest }),
          undefined,
          expired,
        ),
      ),
    command: async (command: FleetCommand) =>
      fleetOutputSchemas["e2e.fleet.command"].parse(
        await web("/api/command", { csrf, payload: { command } }, expired),
      ),
    subscribe(receive: (data: FleetStatus) => void, offline: () => void) {
      if (typeof EventSource === "undefined") return () => {};
      const source = new EventSource("/api/live");
      source.onmessage = (event) => {
        try {
          receive(fleetOutputSchemas["e2e.fleet.status"].parse(JSON.parse(event.data)));
        } catch {
          offline();
        }
      };
      source.addEventListener("offline", offline);
      source.addEventListener("expired", () => {
        source.close();
        expired();
      });
      source.onerror = offline;
      return () => source.close();
    },
  };
}
