import { randomBytes, randomInt } from "node:crypto";
import { sha, fingerprint } from "./fleet-plan.js";
import {
  ensureHost,
  workerLeaseMs,
  hostName,
  isHash,
  type WorkerPins,
  type Enrollment,
  type HostAction,
} from "./host-model.js";
import type { HostConfig } from "./host-config.js";
import type { WorkerAgent, FleetChange } from "@relay/protocol/fleet";

export type Slot = {
  link?: string;
  invite?: { hash: string; until: number };
  supervisor?: string;
  agent?: Omit<WorkerAgent, "paired" | "invitedUntil">;
  id: string;
  session?: string;
  seenAt?: number;
  draining?: boolean;
  controlRevision?: number;
  pins?: WorkerPins;
  active?: {
    jobId: string;
    index: number;
    resources: string[];
    quarantined?: boolean;
    recoveryId?: string;
  };
};
export type Event = {
  at: number;
  action:
    | "submitted"
    | "rerun"
    | "reserved"
    | "launched"
    | "returned"
    | "held"
    | "passed"
    | "failed"
    | "cancelled"
    | "expired"
    | "restored"
    | "acknowledge"
    | "enable"
    | "drain"
    | "assign"
    | "resolve"
    | "invalidated"
    | "reconfigured";
  jobId?: string;
  index?: number;
  worker?: string;
  incident?: string;
  owner?: string;
};

// Include the same role mapping on every replica, independent of array order,
// server address or storage path. The journal holds only the digest.
export function enrollmentDigest(members: Enrollment[], settings?: HostConfig) {
  const tokens = new Map(settings?.workers.map((w) => [w.id, w.token]));
  return fingerprint([
    settings?.operator,
    settings?.viewer,
    members
      .map(({ id, targets, resources }) => ({
        id,
        targets: [...targets].sort(),
        resources: [...(resources ?? [])].sort(),
        token: tokens.get(id),
      }))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)),
  ]);
}
// A restored backup or a replaced worker must also invalidate a pending
// management dialog. A counter alone could roll back to an old value.
export const revision = () => randomInt(1, 2 ** 48 - 1);
export function validWorker(slot: Slot, now: number) {
  return Boolean(slot.session && slot.seenAt !== undefined && slot.seenAt + workerLeaseMs > now);
}

// Matching and mutation run inside the assignment transaction. A consumed
// invitation rotates the slot credential, including on other replicas.
export function checkWorker(slots: Map<string, Slot>, candidate: string, hash: string) {
  const slot =
    candidate === "!" ? [...slots.values()].find((v) => v.link === hash) : slots.get(candidate);
  ensureHost(slot && (!slot.link || slot.link === hash), "Unknown or rotated credential.", 401);
  return slot.id;
}
export function agentStatus(slot: Slot, now: number): WorkerAgent | undefined {
  const invitedUntil = slot.invite && slot.invite.until > now ? slot.invite.until : undefined;
  return slot.agent || invitedUntil || slot.link
    ? { profiles: [], ...slot.agent, invitedUntil, paired: !!slot.link && slot.link !== "revoked" }
    : undefined;
}
function available(slot: Slot, now: number) {
  return slot.draining && !slot.active && !validWorker(slot, now);
}
export function manageWorker(slot: Slot, change: FleetChange, now: number) {
  ensureHost(
    change.revision === (slot.controlRevision ?? 0) && available(slot, now),
    "Pause the worker and wait until it stops.",
    409,
  );
  if (change.action === "invite") {
    const code = randomBytes(32).toString("base64url");
    slot.invite = { hash: sha(code), until: now + 600000 };
    slot.controlRevision = revision();
    return { code, expiresAt: slot.invite.until };
  }
  const agent = slot.agent;
  ensureHost(
    agent?.seenAt !== undefined &&
      agent.seenAt + workerLeaseMs > now &&
      hostName(change.profile) &&
      agent.profiles.includes(change.profile),
    "This worker has not approved that release.",
    409,
  );
  agent.desired = change.profile;
  delete slot.invite;
  slot.controlRevision = revision();
  return { ok: true };
}
export function pairWorker(slot: Slot, claim: string, proof: string, now: number) {
  ensureHost(
    available(slot, now) &&
      slot.invite &&
      slot.invite.hash === claim &&
      slot.invite.until > now &&
      isHash(proof) &&
      proof !== claim,
    "Invalid or expired invitation.",
    401,
  );
  slot.link = proof;
  slot.controlRevision = revision();
  delete slot.invite;
  delete slot.agent;
  delete slot.supervisor;
  delete slot.pins;
  delete slot.session;
}
export function canEnable(slot: Slot, now: number) {
  const agent = slot.agent;
  ensureHost(
    slot.link !== "revoked" &&
      (!slot.link || !!agent) &&
      (!agent ||
        (agent.seenAt !== undefined &&
          agent.seenAt + workerLeaseMs > now &&
          !agent.issue &&
          agent.current &&
          agent.current === agent.desired)),
    "Wait for the agent to confirm its release.",
    409,
  );
  delete slot.invite;
}
export function agentPing(slot: Slot, ping: Extract<HostAction, { action: "agent" }>, now: number) {
  ensureHost(
    Array.isArray(ping.profiles) &&
      ping.profiles.length > 0 &&
      ping.profiles.length <= 32 &&
      ping.profiles.every(hostName) &&
      new Set(ping.profiles).size === ping.profiles.length &&
      (ping.current === undefined ||
        (hostName(ping.current) && ping.profiles.includes(ping.current))) &&
      (ping.issue === undefined || ["profile", "preflight", "start"].includes(ping.issue)),
  );
  ensureHost(
    !slot.supervisor ||
      slot.supervisor === ping.session ||
      slot.agent?.seenAt === undefined ||
      slot.agent.seenAt + workerLeaseMs <= now,
    "Another agent is still connected.",
    409,
  );
  slot.supervisor = ping.session;
  const desired = slot.agent?.desired ?? ping.current ?? ping.profiles[0]!;
  if (
    slot.agent?.current !== ping.current ||
    slot.agent?.issue !== ping.issue ||
    JSON.stringify(slot.agent?.profiles) !== JSON.stringify(ping.profiles)
  )
    slot.controlRevision = revision();
  slot.agent = {
    desired,
    current: ping.current,
    profiles: ping.profiles,
    issue: ping.issue,
    seenAt: now,
  };
  return {
    desired,
    paused: !!slot.draining,
    held: !!slot.active?.quarantined,
    busy: !!slot.active,
  };
}
