import {
  revision,
  validWorker,
  enrollmentDigest,
  manageWorker,
  agentPing,
  checkWorker,
  pairWorker,
  agentStatus,
  canEnable,
  type Slot,
} from "./host-workers.js";
import { inspectCase } from "./host-inspection.js";
import { timingProfile } from "./host-timing.js";
import {
  recordInterrupted,
  listIncidents,
  reviewIncident,
  invalidateIncidents,
} from "./host-incidents.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { fingerprint, identifySelection, sha, type FleetPlan } from "./fleet-plan.js";
import type { Receipt } from "./fleet-report.js";
import { checkRerun, checkRerunSource, failurePlan } from "./host-failures.js";
import { publicCases } from "./host-cases.js";
import { document, summary, repeatPlan, type Assignment, type Job } from "./host-job.js";
import type { HostStorage } from "./host-storage.js";
import {
  type Enrollment,
  type HostAction,
  type HostSnapshot,
  type HostTicket,
  type HostWorker,
  type WorkerPins,
  type Schedule,
  ensureHost,
  hostName,
  HostError,
  isHash,
  isHostId,
  workerLeaseMs,
} from "./host-model.js";
import { HostJournal } from "./host-journal.js";
import { completeShard } from "./host-shard-evidence.js";

export { enrollmentDigest } from "./host-workers.js";
export { reconfigureHost } from "./host-journal.js";

class Queue {
  constructor(
    private readonly journal: HostJournal,
    private readonly enrollment: Enrollment[],
  ) {}
  async cancel(job: Job, reason: "cancelled" | "expired" | "restored") {
    for (const shard of job.shards) {
      if (shard.state === "running") {
        await this.journal.release(
          shard,
          "Execution may have changed the target. Inspect the device before releasing the worker.",
        );
      } else if (shard.state === "reserved" || shard.state === "queued") {
        if (shard.state === "reserved") await this.journal.release(shard);
        shard.state = reason === "restored" ? "blocked" : "cancelled";
        shard.reason =
          reason === "restored"
            ? "Restored snapshot. Inspect the original run before submitting a new plan."
            : reason === "expired"
              ? "Run deadline elapsed."
              : "Cancelled by operator.";
        shard.updatedAt = this.journal.now;
      }
    }
    await this.journal.event({ action: reason, jobId: job.id });
    if (reason !== "expired") await invalidateIncidents(this.journal.tx, job.id);
    job.status = reason === "restored" ? "blocked" : reason;
    await this.journal.save(job);
    if (reason === "expired")
      await recordInterrupted(
        this.journal.tx,
        summary(job, this.journal.epoch),
        await this.journal.plan(job),
      );
  }
  async load(digest: string) {
    const restored = await this.journal.open(digest, this.enrollment);
    for await (const job of this.journal.liveJobs()) {
      if (restored || job.deadline <= this.journal.now) {
        await this.cancel(job, restored ? "restored" : "expired");
        continue;
      }
      let dirty = false;
      for (const shard of job.shards) {
        if (shard.expires === undefined || shard.expires > this.journal.now) continue;
        dirty = true;
        if (shard.state === "running") {
          await this.journal.release(
            shard,
            "Worker lost after launch. Verify side effects before releasing this worker.",
          );
        } else if (shard.state === "reserved") {
          await this.journal.release(shard);
          this.requeue(shard);
        } else throw Error("Invalid expiring assignment");
      }
      if (dirty) {
        await this.journal.save(job);
        if (job.status === "blocked")
          await recordInterrupted(
            this.journal.tx,
            summary(job, this.journal.epoch),
            await this.journal.plan(job),
          );
      }
    }
    if (restored) await this.journal.finishRecovery();
  }
  requeue(shard: Assignment) {
    shard.state = "queued";
    delete shard.startedAt;
    delete shard.session;
    delete shard.lease;
    delete shard.slot;
    delete shard.worker;
    shard.reason = "Released before launch.";
  }
  async submit(id: string, plan: FleetPlan, digest: string, schedule?: Schedule, rerunOf?: string) {
    ensureHost(hostName(id));
    document(plan, digest);
    ensureHost(!plan.failureSource || rerunOf, "Only a verified rerun can narrow a plan.");
    const old = await this.journal.storedJob(id);
    if (old) {
      ensureHost(old.digest === digest, "Run ID already belongs to another plan.", 409);
      return summary(old, this.journal.epoch);
    }
    const recovered = this.journal.recoveredAt;
    ensureHost(
      recovered === undefined ||
        (plan.createdAt > recovered && (!schedule || schedule.start > recovered)),
      "Choose a new plan and scheduling window after recovery.",
      409,
    );
    ensureHost(this.journal.live.size < 64, "Active queue full.", 409);
    ensureHost(
      plan.deadline > this.journal.now && plan.createdAt <= this.journal.now + 30000,
      "Plan has expired or clocks disagree.",
      409,
    );
    ensureHost(!(await this.journal.hasSubmission(digest)), "Plan already submitted.", 409);
    ensureHost(
      this.enrollment.some((m) => m.targets.includes(plan.target)),
      "No enrolled worker supports this target.",
      409,
    );
    if (schedule !== undefined) {
      ensureHost(
        schedule &&
          hostName(schedule.name) &&
          Number.isSafeInteger(schedule.start) &&
          schedule.start >= 0 &&
          schedule.start <= plan.createdAt &&
          plan.deadline - schedule.start <= 86400000,
      );
      await this.journal.reserveWindow(schedule, plan.deadline);
    }
    const job: Job = {
      id,
      epoch: this.journal.epoch,
      rerunOf,
      ...(plan.failureSource && { failureSubset: true }),
      digest,
      status: "queued",
      createdAt: plan.createdAt,
      schedule: schedule ? { name: schedule.name, start: schedule.start } : undefined,
      selectionDigest: identifySelection(
        plan.target,
        plan.shards.flatMap((s) => s.ids),
      ).selectionDigest,
      deadline: plan.deadline,
      target: plan.target,
      machines: plan.machines,
      learnedTests: plan.timing?.learnedTests,
      reserveMs: plan.timing?.reserveMs,
      artifactDigest: plan.artifactDigest,
      projectDigest: plan.projectDigest,
      tests: plan.shards.reduce((n, s) => n + s.ids.length, 0),
      shards: plan.shards.map((s) => ({
        state: "queued",
        index: s.index,
        tests: s.ids.length,
        priority: s.estimateMs,
        updatedAt: this.journal.now,
      })),
    };
    await this.journal.submit(job, plan);
    return summary(job, this.journal.epoch);
  }
  // Submission, the successor link and both events commit together. Multiple
  // operator tabs can only start one successor of any given run, even when
  // the original reply is lost and a later confirmation has a new UUID.
  async rerun(action: Extract<HostAction, { action: "rerun" }>) {
    const { jobId, digest, requestId } = action;
    checkRerun(action);
    const source = await this.journal.getJob(jobId);
    ensureHost(source.digest === digest, "Run changed. Review the current plan.", 409);
    const id = "rerun-" + requestId;
    ensureHost(
      !source.rerunJobId || source.rerunScope === action.scope,
      "Another rerun scope was already selected.",
      409,
    );
    if (source.rerunJobId === id) return { ok: true, jobId: id };
    ensureHost(!(await this.journal.storedJob(id)), "Rerun request already used.", 409);
    if (source.rerunJobId) return { ok: true, jobId: source.rerunJobId };
    checkRerunSource(
      source,
      this.journal.live.has(jobId),
      this.journal.epoch,
      this.journal.workers.values(),
    );
    const original = await this.journal.plan(source);
    const selection = action.scope
      ? await failurePlan(source, original, (i) => this.journal.evidence(source, i))
      : original;
    const plan = repeatPlan(source, selection, this.journal.now);
    source.rerunScope = action.scope;
    await this.submit(id, plan, fingerprint(plan), undefined, source.id);
    source.rerunJobId = id;
    await this.journal.linkRerun(source);
    return { ok: true, jobId: id };
  }
  async snapshot(id?: string): Promise<HostSnapshot> {
    const jobs =
      id !== undefined
        ? [summary(await this.journal.getJob(id), this.journal.epoch)]
        : await Promise.all(
            [
              ...new Set([
                ...this.journal.live.keys(),
                ...(await this.journal.recent()),
                ...[...this.journal.workers.values()].flatMap((w) =>
                  w.active ? [w.active.jobId] : [],
                ),
              ]),
            ].map(async (id) => summary(await this.journal.getJob(id), this.journal.epoch)),
          );
    const workers: HostWorker[] = [];
    for (const slot of this.journal.workers.values()) {
      const member = this.enrollment.find((m) => m.id === slot.id);
      if (!member && !slot.active) continue;
      const pins = slot.pins;
      const work = pins
        ? [...this.journal.live.values()].filter(
            (job) => job.target === pins.target && job.shards.some((s) => s.state === "queued"),
          )
        : [];
      const matchingJobs = pins
        ? work
            .filter(
              (job) =>
                job.artifactDigest === pins.artifactDigest &&
                job.projectDigest === pins.projectDigest,
            )
            .map((job) => job.id)
        : undefined;
      workers.push({
        id: slot.id,
        matchingJobs,
        targets:
          pins && validWorker(slot, this.journal.now) ? [pins.target] : (member?.targets ?? []),
        mismatch: pins && !slot.active && work.length > 0 && matchingJobs?.length === 0,
        online: validWorker(slot, this.journal.now),
        agent: agentStatus(slot, this.journal.now),
        draining: Boolean(slot.draining || !member),
        controlRevision: slot.controlRevision ?? 0,
        seenAt: slot.seenAt ?? null,
        quarantined: slot.active?.quarantined,
        recoveryId: slot.active?.recoveryId,
        jobId: slot.active?.jobId,
        index: slot.active?.index,
        resources: slot.active?.resources ?? member?.resources,
      });
    }
    return {
      now: this.journal.now,
      workers,
      incidents: await listIncidents(this.journal.tx),
      jobs: jobs.sort((a, b) => b.createdAt - a.createdAt),
    };
  }
  async poll(slot: Slot, session: string, pins: WorkerPins) {
    const member = this.enrollment.find((m) => m.id === slot.id);
    ensureHost(
      member &&
        pins &&
        member.targets.includes(pins.target) &&
        isHash(pins.projectDigest) &&
        isHash(pins.artifactDigest),
      "Unsupported target or missing build pins.",
    );
    ensureHost(
      !validWorker(slot, this.journal.now) || slot.session === session,
      "Worker is already online in another process.",
      409,
    );
    // A lost poll reply can be recovered only by the same process and
    // only before launch. Replaying a reply never extends a reservation.
    if (slot.active && !slot.active.quarantined) {
      const { jobId, index } = slot.active;
      const job = await this.journal.getJob(jobId);
      const shard = job.shards[index - 1];
      ensureHost(
        slot.session === session &&
          isDeepStrictEqual(slot.pins, pins) &&
          shard?.worker === slot.id &&
          shard.session === session &&
          shard.state === "reserved" &&
          shard.expires &&
          shard.expires > this.journal.now &&
          shard.lease &&
          shard.slot,
        "Worker already has an assignment.",
        409,
      );
      return {
        state: "claimed",
        replayed: true,
        claim: {
          jobId,
          index,
          lease: shard.lease,
          slot: shard.slot,
          digest: job.digest,
          plan: await this.journal.plan(job),
        },
      };
    }
    slot.pins = {
      target: pins.target,
      projectDigest: pins.projectDigest,
      artifactDigest: pins.artifactDigest,
    };
    slot.session = session;
    slot.seenAt = this.journal.now;
    await this.journal.saveSlot(slot);
    if (slot.active?.quarantined) return { state: "quarantined" };
    if (slot.draining) return { state: "draining" };
    const resources = member.resources ?? [];
    if (
      [...this.journal.workers.values()].some((w) =>
        w.active?.resources.some((name) => resources.includes(name)),
      )
    )
      return { state: "busy" };
    let mismatch = false;
    for (const job of [...this.journal.live.values()].sort(
      (a, b) => a.deadline - b.deadline || a.createdAt - b.createdAt,
    )) {
      // A receipt that begins before plan creation cannot be verified.
      if (job.target !== pins.target || job.createdAt > this.journal.now) continue;
      if (job.artifactDigest !== pins.artifactDigest || job.projectDigest !== pins.projectDigest) {
        mismatch = true;
        continue;
      }
      const free = new Set(Array.from({ length: job.machines }, (_, i) => i + 1));
      for (const shard of job.shards) if (shard.expires) free.delete(shard.slot!);
      const target = [...job.shards]
        .filter((s) => s.state === "queued")
        .sort((a, b) => b.priority - a.priority || a.index - b.index)[0];
      if (!target || !free.size) continue;
      const lease = randomUUID();
      const number = [...free][0]!;
      Object.assign(target, {
        worker: slot.id,
        updatedAt: this.journal.now,
        state: "reserved",
        startedAt: this.journal.now,
        lease,
        session,
        slot: number,
        expires: this.journal.now + workerLeaseMs,
        reason: undefined,
      });
      slot.active = { jobId: job.id, index: target.index, resources };
      await this.journal.event({
        action: "reserved",
        jobId: job.id,
        index: target.index,
        worker: slot.id,
      });
      await this.journal.saveSlot(slot);
      await this.journal.save(job);
      return {
        state: "claimed",
        claim: {
          jobId: job.id,
          index: target.index,
          slot: number,
          lease,
          digest: job.digest,
          plan: await this.journal.plan(job),
        },
      };
    }
    return { state: mismatch ? "mismatch" : "idle" };
  }
  async work(
    slot: Slot,
    action: HostAction & HostTicket & { session: string },
    payload?: { receipt: Receipt; report: Buffer },
  ) {
    const { session, index, jobId, lease } = action;
    const job = await this.journal.getJob(jobId);
    const shard = job.shards[index - 1];
    ensureHost(
      Number.isSafeInteger(index) &&
        isHostId(lease) &&
        shard &&
        shard.worker === slot.id &&
        shard.session === session &&
        shard.lease === lease,
      "Stale worker assignment.",
      409,
    );
    if (
      action.action === "finish" &&
      shard.receipt &&
      payload?.receipt?.sha256 === shard.receipt.sha256 &&
      sha(payload.report) === shard.receipt.sha256 &&
      isDeepStrictEqual(payload.receipt, shard.receipt)
    )
      return { state: shard.state };
    ensureHost(
      slot.session === session &&
        slot.active?.jobId === jobId &&
        slot.active.index === index &&
        !slot.active.quarantined &&
        shard.expires !== undefined &&
        shard.expires > this.journal.now,
      "Assignment no longer live.",
      409,
    );
    slot.seenAt = shard.updatedAt = this.journal.now;
    shard.expires = this.journal.now + workerLeaseMs;
    await this.journal.saveSlot(slot);
    if (action.action === "finish") {
      ensureHost(payload && shard.state === "running", "Launch was not confirmed.", 409);
      return completeShard(this.journal, job, shard, payload.receipt, payload.report);
    }
    if (action.action === "begin") {
      ensureHost(shard.state === "reserved", "Launch permission is single use.", 409);
      shard.state = "running";
      await this.journal.event({ action: "launched", jobId, index, worker: slot.id });
    } else if (action.action === "abandon") {
      if (shard.state === "running")
        await this.journal.release(
          shard,
          "Execution interrupted. Inspect the target and saved local evidence.",
        );
      else {
        slot.draining = true;
        slot.controlRevision = revision();
        await this.journal.release(shard);
        this.requeue(shard);
      }
    } else ensureHost(action.action === "renew");
    await this.journal.save(job);
    if (job.status === "blocked")
      await recordInterrupted(
        this.journal.tx,
        summary(job, this.journal.epoch),
        await this.journal.plan(job),
      );
    return { state: shard.state };
  }
  async dispatch(
    worker: string | undefined,
    action: HostAction,
    payload?: { receipt: Receipt; report: Buffer },
  ) {
    if (worker !== undefined) {
      const slot = this.journal.workers.get(worker);
      ensureHost(
        slot &&
          this.enrollment.some((m) => m.id === worker) &&
          "session" in action &&
          isHostId(action.session),
        "Worker is not authorized for this action.",
        403,
      );
      if (action.action === "agent") {
        const response = agentPing(slot, action, this.journal.now);
        await this.journal.saveSlot(slot);
        return response;
      }
      if (action.action === "poll") return this.poll(slot, action.session, action.pins);
      if (action.action === "leave") {
        ensureHost(
          slot.session === action.session && (!slot.active || slot.active.quarantined),
          "Worker still holds an assignment.",
          409,
        );
        delete slot.session;
        await this.journal.saveSlot(slot);
        return { ok: true };
      }
      return this.work(slot, action, payload);
    }
    switch (action.action) {
      case "review": {
        const { id, jobId, owner, decision } = action;
        const item = await reviewIncident(
          this.journal.tx,
          id,
          jobId,
          decision,
          owner,
          action.expectedOwner,
          action.expectedUpdatedAt,
        );
        await this.journal.event({ action: decision, jobId, incident: id, owner });
        return item;
      }
      case "configure":
      case "invite": {
        const slot = this.journal.workers.get(action.worker);
        ensureHost(slot, "Unknown worker.", 404);
        const result = manageWorker(slot, action, this.journal.now);
        await this.journal.saveSlot(slot);
        return result;
      }
      case "events":
        return { events: await this.journal.events(action.jobId) };
      case "timing":
        return timingProfile(this.journal.tx, action, this.journal.epoch);
      case "status":
        return this.snapshot(action.jobId);
      case "inspect": {
        const job = await this.journal.getJob(action.focus.jobId);
        return inspectCase(
          this.journal.tx,
          job,
          await this.journal.plan(job),
          action.focus,
          await this.journal.evidence(job, action.focus.index),
        );
      }
      case "cases": {
        const job = await this.journal.getJob(action.jobId);
        ensureHost(job.digest === action.digest, "Run changed.", 409);
        return publicCases(
          await this.journal.plan(job),
          action.index,
          await this.journal.evidence(job, action.index),
        );
      }
      case "rerun":
        return this.rerun(action);
      case "submit":
        return this.submit(action.jobId, action.plan, action.digest, action.schedule);
      case "manifest": {
        const job = await this.journal.getJob(action.jobId);
        ensureHost(
          !job.prunedAt,
          "The coordinator copy was pruned. Use the archived release export.",
          410,
        );
        return { job: summary(job, this.journal.epoch), plan: await this.journal.plan(job) };
      }
      case "evidence":
        return this.journal.evidence(await this.journal.getJob(action.jobId), action.index);
      case "drain":
      case "enable":
      case "acknowledge": {
        const slot = this.journal.workers.get(action.worker);
        ensureHost(slot, "Unknown worker.", 404);
        if (action.action === "acknowledge") {
          ensureHost(
            slot.active?.quarantined &&
              slot.active.jobId === action.jobId &&
              slot.active.index === action.index &&
              slot.active.recoveryId === action.recoveryId,
            "No matching worker hold.",
            409,
          );
          if (action.expectedUpdatedAt !== undefined) {
            const held = await this.journal.getJob(action.jobId);
            ensureHost(
              held.shards[action.index - 1]?.updatedAt === action.expectedUpdatedAt,
              "Worker hold changed. Refresh before reviewing.",
              409,
            );
          }
          await this.journal.event({
            action: "acknowledge",
            worker: slot.id,
            jobId: action.jobId,
            index: action.index,
          });
          delete slot.active;
          delete slot.session;
          slot.draining = true;
        } else {
          ensureHost(
            action.expectedRevision === undefined ||
              action.expectedRevision === (slot.controlRevision ?? 0),
            "Worker changed. Refresh before managing this worker.",
            409,
          );
          if (action.action === "enable")
            ensureHost(!slot.active?.quarantined, "Acknowledge this worker hold first.", 409);
          if (action.action === "enable") canEnable(slot, this.journal.now);
          slot.draining = action.action === "drain";
          await this.journal.event({ action: action.action, worker: slot.id });
        }
        slot.controlRevision = revision();
        await this.journal.saveSlot(slot);
        return { ok: true };
      }
      case "cancel": {
        const job = await this.journal.getJob(action.jobId);
        ensureHost(
          action.digest === undefined || action.digest === job.digest,
          "Run changed. Refresh before cancelling.",
          409,
        );
        ensureHost(this.journal.live.has(job.id), "Run is already terminal.", 409);
        await this.cancel(job, "cancelled");
        return summary(job, this.journal.epoch);
      }
      default:
        throw new HostError("Unknown operator action.", 403);
    }
  }
}

export function hostCoordinator(
  storage: HostStorage,
  workers: Enrollment[],
  digest = enrollmentDigest(workers),
) {
  return async (
    worker: string | undefined,
    action: HostAction,
    payload?: { receipt: Receipt; report: Buffer },
    credentialHash?: string,
  ) =>
    storage.transaction(async (tx) => {
      const journal = new HostJournal(tx, await tx.now());
      const queue = new Queue(journal, workers);
      await queue.load(digest);
      if (action.action === "pair") {
        const slot = journal.workers.get(action.worker);
        ensureHost(
          slot &&
            credentialHash &&
            ![...journal.workers.values()].some((v) => v.link === action.proof),
          "Invalid invitation.",
          401,
        );
        pairWorker(slot, credentialHash, action.proof, await tx.now());
        await journal.saveSlot(slot);
        return { ok: true };
      }
      if (worker && credentialHash) worker = checkWorker(journal.workers, worker, credentialHash);
      return queue.dispatch(worker, action, payload);
    });
}
