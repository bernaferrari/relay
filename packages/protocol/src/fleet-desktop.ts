import * as z from "zod/v4";
import type { FleetSnapshot, FleetWorker } from "./e2e-fleet.js";

const worker = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
export const desktopHandoffRequest = z.strictObject({ worker, revision: z.int().nonnegative() });

// Accept an exact, canonical HTTPS destination. In particular, no authority
// credentials, query, fragment, encoded delimiters or redirect parameters.
const destination = z
  .string()
  .max(1024)
  .refine((value) => {
    if (!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?(?:\/[A-Za-z0-9._~-]+)*\/?$/.test(value)) return false;
    const url = URL.parse(value);
    return (
      !!url &&
      (url.href === value || url.origin === value) &&
      url.hostname.length <= 253 &&
      url.hostname.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))
    );
  });
export const desktopHandoffReply = z.strictObject({ url: destination });
export const desktopGatewaysSchema = z
  .array(z.strictObject({ worker, url: destination }))
  .min(1)
  .max(128);

// This is an observation, not an exclusive lease. The gateway separately
// authenticates and arbitrates control. A stale UI cannot authorize access.
export function desktopReadiness(worker: FleetWorker, snapshot: FleetSnapshot) {
  if (!worker.targets.length || worker.controlRevision === undefined) return "unavailable";
  if (worker.quarantined || worker.recoveryId) return "held";
  if (!worker.draining) return "pause";
  if (
    worker.online ||
    worker.jobId ||
    worker.index !== undefined ||
    snapshot.jobs.some((job) =>
      job.shards.some(
        (shard) =>
          shard.worker === worker.id && (shard.state === "reserved" || shard.state === "running"),
      ),
    )
  )
    return "waiting";
  if (
    worker.agent &&
    (worker.agent.invitedUntil ||
      worker.agent.seenAt === undefined ||
      worker.agent.seenAt > snapshot.now ||
      worker.agent.seenAt + 45000 <= snapshot.now)
  )
    return "agent";
  return "ready";
}
