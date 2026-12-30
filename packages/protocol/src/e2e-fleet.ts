import { workerAgentSchema } from "./fleet-inspection.js";
import * as z from "zod/v4";

// This is the complete public projection of a coordinator. Plans, reports,
// worker pins, leases, credentials and paths have no renderer representation.
const label = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,95}$/);
const target = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/);
const hash = z.string().regex(/^[0-9a-f]{64}$/);
const time = z.int().nonnegative().max(8_640_000_000_000_000);
const count = z.int().nonnegative();
const index = z.int().min(1).max(128);
const message = z
  .string()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}\p{Cs}]+$/u);

const shard = z
  .strictObject({
    index,
    tests: z.int().min(1).max(10000),
    state: z.enum(["queued", "reserved", "running", "passed", "failed", "blocked", "cancelled"]),
    passedTests: count.optional(),
    estimateMs: count.optional(),
    startedAt: time.optional(),
    worker: label.optional(),
    updatedAt: time,
    reason: message.optional(),
  })
  .refine((batch) => {
    if (batch.passedTests === undefined) return true;
    if (batch.state === "passed") return batch.passedTests === batch.tests;
    return batch.state === "failed" && batch.passedTests < batch.tests;
  });
const job = z.strictObject({
  id: label,
  target,
  createdAt: time,
  schedule: z.strictObject({ name: label, start: time }).optional(),
  selectionDigest: hash.optional(),
  machines: z.int().min(1).max(128).optional(),
  reserveMs: count.max(86400000).optional(),
  learnedTests: count.max(10000).optional(),
  prunedAt: time.optional(),
  rerunOf: label.optional(),
  failedRerunTests: z.int().min(1).max(10000).optional(),
  failureSubset: z.literal(true).optional(),
  rerunJobId: label.optional(),
  rerunBlocked: z.literal("restored").optional(),
  deadline: time,
  digest: hash,
  tests: z.int().min(1).max(10000),
  status: z.enum(["queued", "running", "passed", "failed", "blocked", "cancelled", "expired"]),
  shards: z.array(shard).min(1).max(128),
});
const worker = z.strictObject({
  id: label,
  targets: z.array(target).max(64),
  seenAt: time.nullable(),
  online: z.boolean(),
  draining: z.boolean(),
  mismatch: z.boolean().optional(),
  agent: workerAgentSchema.optional(),
  matchingJobs: z.array(label).max(64).optional(),
  controlRevision: count.optional(),
  jobId: label.optional(),
  index: index.optional(),
  quarantined: z.boolean().optional(),
  recoveryId: z.uuidv4().optional(),
  resources: z.array(label).max(64).optional(),
});
const triage = z.strictObject({
  category: z.enum([
    "regression",
    "assertion",
    "locator",
    "setup",
    "infrastructure",
    "cleanup",
    "flake",
    "review",
  ]),
  priority: z.enum(["high", "medium", "low"]),
  summary: message,
  nextAction: message,
  evidence: z.strictObject({
    jobId: label,
    shard: index,
    caseHash: hash.optional(),
    step: z.int().positive().optional(),
    line: z.int().positive().optional(),
    worker: label.optional(),
  }),
  baselineJob: label.optional(),
  recoveredJob: label.optional(),
  recurrences: count,
  affectedNow: count,
});
export const fleetIncidentSchema = z.strictObject({
  id: hash,
  kind: label,
  target,
  state: z.enum(["open", "passing", "resolved"]),
  firstJob: label,
  lastJob: label,
  occurrences: z.int().positive(),
  affected: count,
  owner: label.optional(),
  possibleFlake: z.boolean(),
  updatedAt: time,
  triage: triage.optional(),
});
export const fleetSnapshotSchema = z.strictObject({
  now: time,
  // A restored snapshot may include held workers from the old enrollment.
  workers: z.array(worker).max(256),
  jobs: z.array(job).max(64 + 128 + 50),
  incidents: z.array(fleetIncidentSchema).max(100),
});
const event = z.strictObject({
  at: time,
  action: z.enum([
    "submitted",
    "rerun",
    "reserved",
    "launched",
    "returned",
    "held",
    "passed",
    "failed",
    "cancelled",
    "expired",
    "restored",
    "acknowledge",
    "enable",
    "drain",
    "assign",
    "resolve",
    "invalidated",
    "reconfigured",
  ]),
  jobId: label.optional(),
  index: index.optional(),
  worker: label.optional(),
  incident: hash.optional(),
  owner: label.optional(),
});

const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.enum(["drain", "enable"]), worker: label, expectedRevision: count }),
  z.strictObject({
    action: z.literal("rerun"),
    jobId: label,
    digest: hash,
    requestId: z.uuidv4(),
    scope: z.literal("failed").optional(),
  }),
  z.strictObject({ action: z.literal("cancel"), jobId: label, digest: hash }),
  z.strictObject({
    action: z.literal("acknowledge"),
    worker: label,
    jobId: label,
    index,
    expectedUpdatedAt: time,
    recoveryId: z.uuidv4().optional(),
    confirmStopped: z.literal(true),
  }),
  z.strictObject({
    action: z.literal("review"),
    id: hash,
    jobId: label,
    decision: z.enum(["assign", "resolve"]),
    owner: label,
    expectedOwner: label.nullable(),
    expectedUpdatedAt: time,
  }),
]);

export const fleetInputSchemas = {
  "e2e.fleet.status": z.strictObject({}),
  "e2e.fleet.events": z.strictObject({ jobId: label.optional() }),
  "e2e.fleet.command": z.strictObject({ command }),
};

export const fleetOutputSchemas = {
  "e2e.fleet.status": z.discriminatedUnion("mode", [
    z.strictObject({ mode: z.literal("unconfigured") }),
    z.strictObject({ mode: z.enum(["viewer", "operator"]), snapshot: fleetSnapshotSchema }),
  ]),
  "e2e.fleet.events": z.strictObject({ events: z.array(event).max(512) }),
  "e2e.fleet.command": z.strictObject({ ok: z.literal(true), jobId: label.optional() }),
};

export type FleetStatus = z.output<(typeof fleetOutputSchemas)["e2e.fleet.status"]>;
export type FleetSnapshot = z.output<typeof fleetSnapshotSchema>;
export type FleetWorker = z.output<typeof worker>;
export type FleetJob = z.output<typeof job>;
export type FleetShard = z.output<typeof shard>;
export type FleetIncident = z.output<typeof fleetIncidentSchema>;
export type FleetTriage = z.output<typeof triage>;
export type FleetEvent = z.output<typeof event>;
export type FleetCommand = z.output<typeof command>;

export const fleetCaseResultsSchema = z.strictObject({
  tests: z
    .array(
      z.strictObject({
        caseHash: hash,
        status: z.enum(["passed", "review", "blocked"]),
        durationMs: count,
        attempts: count,
        steps: count,
        failedStep: z.int().positive().optional(),
      }),
    )
    .min(1)
    .max(10000),
});
export type FleetCaseResults = z.output<typeof fleetCaseResultsSchema>;
export type FleetRole = "viewer" | "reviewer" | "operator" | "admin";
export function fleetAllowed(role: FleetRole, action: FleetCommand["action"]) {
  switch (action) {
    case "review":
      return role === "reviewer" || role === "operator" || role === "admin";
    case "rerun":
    case "cancel":
      return role === "operator" || role === "admin";
    case "acknowledge":
    case "drain":
    case "enable":
      return role === "admin";
    default:
      return false;
  }
}
