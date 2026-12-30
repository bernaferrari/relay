import { isAbsolute } from "node:path";
import { HostError, hostTransport, readCredentials } from "@relay/e2e/host-bridge";
import {
  fleetCaseResultsSchema,
  fleetIncidentSchema,
  fleetSnapshotSchema,
  fleetOutputSchemas,
  type FleetCommand,
  type FleetSnapshot,
  type FleetStatus,
} from "@relay/protocol/fleet";
import { HttpError } from "../http-error.js";

type HostRequest =
  | { action: "inspect"; focus: import("@relay/protocol/fleet").FleetFocus }
  | import("@relay/protocol/fleet").FleetChange
  | FleetCommand
  | { action: "status" | "events"; jobId?: string }
  | { action: "cases"; jobId: string; index: number; digest: string };

const unavailable = () =>
  new HttpError(
    503,
    "Relay could not reach the fleet. Check the coordinator and its connection settings.",
  );
const invalid = () =>
  new HttpError(502, "The coordinator returned an unexpected response. Check the fleet version.");
const changed = () =>
  new HttpError(409, "The fleet changed. Refresh and review the current state before continuing.");
const denied = () => new HttpError(403, "This action requires local fleet operator access.");

export type FleetEndpoint = { credential: string; access: "viewer" | "operator" };
export async function connection(endpoint?: FleetEndpoint) {
  const viewer = endpoint
    ? endpoint.access === "viewer"
      ? endpoint.credential
      : undefined
    : process.env.RELAY_FLEET_VIEWER;
  const operator = endpoint
    ? endpoint.access === "operator"
      ? endpoint.credential
      : undefined
    : process.env.RELAY_FLEET_OPERATOR;
  if (!viewer && !operator) return;
  const path = operator || viewer!;
  if ((operator && viewer) || !isAbsolute(path))
    throw new HttpError(503, "Configure one absolute path to a fleet viewer or operator file.");
  // Re-read on each request so a local rotation takes effect without a restart.
  const credentials = await readCredentials(path).catch(() => {
    throw new HttpError(503, "Check the fleet credential file, its owner and its permissions.");
  });
  const call = hostTransport<HostRequest>(credentials, 8 * 1024 * 1024);
  async function send(command: HostRequest) {
    let result: Record<string, unknown>;
    try {
      result = await call<Record<string, unknown>>(command);
    } catch (error) {
      // Coordinator (or upstream proxy) diagnostics must never reach the app.
      if (error instanceof HostError) {
        if (error.status === 401 || error.status === 403)
          throw new HttpError(403, "The coordinator rejected the configured fleet credential.");
        if ([404, 409, 410].includes(error.status)) throw changed();
      }
      throw unavailable();
    }
    const encoded = JSON.stringify(result);
    if (
      Array.isArray(result) ||
      encoded.includes(credentials.token) ||
      encoded.includes(credentials.url)
    )
      throw invalid();
    return result;
  }
  const { access, ...raw } = await send({ action: "status" });
  const snapshot = fleetSnapshotSchema.safeParse(raw);
  if (!snapshot.success || (access !== undefined && access !== "viewer" && access !== "operator"))
    throw invalid();
  // A local viewer file cannot elevate its privileges, even if someone
  // accidentally copied an operator credential there (or vice versa).
  const mode = operator && access === "operator" ? ("operator" as const) : ("viewer" as const);
  return { mode, snapshot: snapshot.data, send };
}

export async function fleetStatus(endpoint?: FleetEndpoint): Promise<FleetStatus> {
  const c = await connection(endpoint);
  if (!c) return { mode: "unconfigured" };
  return { mode: c.mode, snapshot: c.snapshot };
}

export async function fleetEvents(jobId?: string, endpoint?: FleetEndpoint) {
  const c = await connection(endpoint);
  if (c?.mode !== "operator") throw denied();
  const result = await c.send({ action: "events", jobId });
  const events = fleetOutputSchemas["e2e.fleet.events"].safeParse(result);
  if (!events.success) throw invalid();
  return events.data;
}

// Refuse actions no longer offered by the latest snapshot. These same
// preconditions travel with the request for the coordinator's atomic check.
function request(snapshot: FleetSnapshot, command: FleetCommand): HostRequest {
  switch (command.action) {
    case "drain":
    case "enable": {
      const worker = snapshot.workers.find((w) => w.id === command.worker);
      if (
        !worker ||
        worker.quarantined ||
        worker.draining !== (command.action === "enable") ||
        (worker.controlRevision ?? 0) !== command.expectedRevision
      )
        throw changed();
      return command;
    }
    case "rerun": {
      const job = snapshot.jobs.find((j) => j.id === command.jobId);
      if (
        !job ||
        job.digest !== command.digest ||
        (!job.rerunJobId &&
          (job.rerunBlocked ||
            (command.scope === "failed" && (job.status !== "failed" || !job.failedRerunTests)) ||
            job.prunedAt !== undefined ||
            job.status === "queued" ||
            job.status === "running" ||
            snapshot.workers.some((w) => w.jobId === job.id && w.quarantined)))
      )
        throw changed();
      return command;
    }
    case "cancel": {
      const job = snapshot.jobs.find((j) => j.id === command.jobId);
      if (!job || job.digest !== command.digest || !["queued", "running"].includes(job.status))
        throw changed();
      return command;
    }
    case "acknowledge": {
      const { worker, jobId, index, recoveryId, expectedUpdatedAt } = command;
      const held = snapshot.workers.find((w) => w.id === worker);
      const shard = snapshot.jobs
        .find((j) => j.id === jobId)
        ?.shards.find((s) => s.index === index);
      if (
        !command.confirmStopped ||
        !held?.quarantined ||
        held.jobId !== jobId ||
        held.index !== index ||
        held.recoveryId !== recoveryId ||
        shard?.worker !== worker ||
        shard.updatedAt !== expectedUpdatedAt
      )
        throw changed();
      return command;
    }
    case "review": {
      const incident = snapshot.incidents.find((i) => i.id === command.id);
      if (
        !incident ||
        incident.lastJob !== command.jobId ||
        incident.updatedAt !== command.expectedUpdatedAt ||
        (incident.owner ?? null) !== command.expectedOwner ||
        (command.decision === "resolve" && incident.state !== "passing")
      )
        throw changed();
      return command;
    }
  }
}

export async function fleetCommand(
  command: FleetCommand,
  endpoint?: FleetEndpoint,
  requireSession?: () => void,
): Promise<{ ok: true; jobId?: string }> {
  const c = await connection(endpoint);
  if (c?.mode !== "operator") throw denied();
  // A hosted user may have signed out during the coordinator status request.
  requireSession?.();
  const result = await c.send(request(c.snapshot, command));
  if (command.action === "rerun") {
    const response = fleetOutputSchemas["e2e.fleet.command"].safeParse(result);
    if (
      !response.success ||
      !response.data.jobId ||
      response.data.jobId === command.jobId ||
      !/^rerun-[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/.test(
        response.data.jobId,
      )
    )
      throw invalid();
    return response.data;
  }
  if (command.action === "cancel") {
    if (
      result.id !== command.jobId ||
      result.digest !== command.digest ||
      result.status !== "cancelled"
    )
      throw invalid();
  } else if (command.action === "review") {
    const item = fleetIncidentSchema.safeParse(result);
    if (
      !item.success ||
      item.data.id !== command.id ||
      item.data.lastJob !== command.jobId ||
      item.data.owner !== command.owner ||
      (command.decision === "resolve" && item.data.state !== "resolved")
    )
      throw invalid();
  } else if (result.ok !== true) throw invalid();
  return { ok: true as const };
}

export async function fleetCases(
  endpoint: FleetEndpoint,
  jobId: string,
  index: number,
  digest: string,
) {
  const c = await connection(endpoint);
  const job = c?.snapshot.jobs.find((j) => j.id === jobId && j.digest === digest);
  const batch = job?.shards.find((s) => s.index === index);
  if (!c || !batch || job?.prunedAt != null || !["passed", "failed"].includes(batch.state))
    throw changed();
  const data = fleetCaseResultsSchema.safeParse(
    await c.send({ action: "cases", jobId, index, digest }),
  );
  if (
    !data.success ||
    data.data.tests.length !== batch.tests ||
    new Set(data.data.tests.map((t) => t.caseHash)).size !== batch.tests
  )
    throw invalid();
  return data.data;
}
