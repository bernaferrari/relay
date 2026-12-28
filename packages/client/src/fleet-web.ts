import {
  fleetOutputSchemas,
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
};

// This client only talks to the dedicated same-origin web service. There
// are no desktop tokens, arbitrary URLs or generic operation dispatch.
async function web(
  path: string,
  opts?: { csrf: string; command?: FleetCommand },
  expired?: () => void,
) {
  const response = await fetch(path, {
    method: opts ? "POST" : "GET",
    credentials: "same-origin",
    redirect: "error",
    cache: "no-store",
    headers: opts ? { "Content-Type": "application/json", "X-Relay-CSRF": opts.csrf } : {},
    body: opts?.command ? JSON.stringify({ command: opts.command }) : undefined,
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
export function fleetWebClient(session: FleetSession, expired: () => void) {
  const csrf = session.csrf;
  if (!session.user || !csrf) throw Error("Sign in to Fleet.");
  return {
    webRole: session.user.role,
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
        await web("/api/command", { csrf, command }, expired),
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
