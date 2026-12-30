import type { HostIncident } from "./host-incidents.js";
import type { FleetPlan } from "./fleet-plan.js";
export type HostShard = {
  index: number;
  tests: number;
  /** Absent when the coordinator cannot verify case outcomes for this batch. */
  passedTests?: number;
  startedAt?: number;
  estimateMs?: number;
  state: "queued" | "reserved" | "running" | "passed" | "failed" | "blocked" | "cancelled";
  worker?: string;
  updatedAt: number;
  reason?: string;
};
export type HostJob = {
  id: string;
  target: string;
  createdAt: number;
  schedule?: Schedule;
  machines?: number;
  learnedTests?: number;
  reserveMs?: number;
  rerunOf?: string;
  failedRerunTests?: number;
  failureSubset?: true;
  rerunJobId?: string;
  rerunBlocked?: "restored";
  selectionDigest?: string;
  prunedAt?: number;
  deadline: number;
  digest: string;
  tests: number;
  status: "queued" | "running" | "passed" | "failed" | "blocked" | "cancelled" | "expired";
  shards: HostShard[];
};
export type HostWorker = {
  agent?: import("@relay/protocol/fleet").WorkerAgent;
  id: string;
  targets: string[];
  seenAt: number | null;
  online: boolean;
  draining: boolean;
  controlRevision?: number;
  mismatch?: boolean;
  matchingJobs?: string[];
  jobId?: string;
  index?: number;
  quarantined?: boolean;
  recoveryId?: string;
  resources?: string[];
};
export type HostSnapshot = {
  now: number;
  workers: HostWorker[];
  jobs: HostJob[];
  incidents?: HostIncident[];
};
export type Enrollment = { id: string; targets: string[]; resources?: string[] };
export type WorkerPins = { target: string; projectDigest: string; artifactDigest: string };
export type HostTicket = { jobId: string; index: number; lease: string };
export type HostClaim = HostTicket & { plan: FleetPlan; digest: string; slot: number };
export type Schedule = { name: string; start: number };
export type HostAction =
  | import("@relay/protocol/fleet").FleetChange
  | { action: "pair"; worker: string; proof: string }
  | {
      action: "agent";
      session: string;
      profiles: string[];
      current?: string;
      issue?: "profile" | "start" | "preflight";
    }
  | { action: "inspect"; focus: import("@relay/protocol/fleet").FleetFocus }
  | { action: "submit"; jobId: string; plan: FleetPlan; digest: string; schedule?: Schedule }
  | { action: "status" | "events"; jobId?: string }
  | { action: "timing"; name: string; target: string; projectDigest: string }
  | { action: "cases"; jobId: string; index: number; digest: string }
  | { action: "rerun"; jobId: string; digest: string; requestId: string; scope?: "failed" }
  | {
      action: "review";
      id: string;
      jobId: string;
      decision: "assign" | "resolve";
      owner: string;
      expectedOwner?: string | null;
      expectedUpdatedAt?: number;
    }
  | { action: "drain" | "enable"; worker: string; expectedRevision?: number }
  | { action: "cancel" | "manifest"; jobId: string; digest?: string }
  | {
      action: "acknowledge";
      worker: string;
      jobId: string;
      index: number;
      recoveryId?: string;
      expectedUpdatedAt?: number;
    }
  | { action: "evidence"; jobId: string; index: number }
  | { action: "poll"; session: string; pins: WorkerPins }
  | { action: "leave"; session: string }
  | ({ action: "begin" | "renew" | "abandon" | "finish"; session: string } & HostTicket);
export const workerLeaseMs = 45000;
export const maxReport = 32 * 1024 * 1024;
export const maxPlan = 8 * 1024 * 1024;

export { HostError, ensureHost } from "./host-bridge.js";
export function hostName(name: unknown): name is string {
  return typeof name === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(name);
}
export const isHostId = (id: unknown): id is string =>
  typeof id === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
export const isHash = (id: unknown): id is string =>
  typeof id === "string" && /^[0-9a-f]{64}$/.test(id);
