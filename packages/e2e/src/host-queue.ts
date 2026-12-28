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
  type Event,
} from "./host-workers.js";
export { enrollmentDigest } from "./host-workers.js";
import { indexResults, inspectCase } from "./host-inspection.js";
import type { Report } from "e2e";
import { recordTiming, timingProfile } from "./host-timing.js";
import type { HostConfig } from "./host-config.js";
import {
  recordShard,
  recordInterrupted,
  listIncidents,
  reviewIncident,
  invalidateIncidents,
} from "./host-incidents.js";
import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { fingerprint, identifySelection, sha, type FleetPlan } from "./fleet-plan.js";
import { inspect, type Receipt } from "./fleet-report.js";
import { publicCases, verifiedPassCount } from "./host-cases.js";
import { document, status, summary, repeatPlan, type Assignment, type Job } from "./host-job.js";
import type { HostStorage, HostTransaction } from "./host-storage.js";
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
  maxReport,
  workerLeaseMs,
} from "./host-model.js";

const key = (id: string) => "job:" + id;
const reportKey = (id: string, index: number) => "report:" + id + ":" + index;
const json = JSON.stringify;
const parse = <T>(value: string | undefined): T | undefined =>
  value === undefined ? undefined : (JSON.parse(value) as T);
// Each operation owns a serializable transaction. Only live jobs and small
// worker records need to be read on a poll. Reports stay out of the hot path.
class Queue {
  private epoch?: string;
  private recoveredAt?: number;
  readonly workers = new Map<string, Slot>();
  readonly live = new Map<string, Job>();
  constructor(
    private tx: HostTransaction,
    private now: number,
    private enrollment: Enrollment[],
  ) {}
  async read<T>(id: string) {
    return parse<T>(await this.tx.get(id));
  }
  async write(id: string, value: unknown) {
    await this.tx.put(id, json(value));
  }
  async event(event: Omit<Event, "at">) {
    const entry = { at: this.now, ...event };
    for (const name of ["events", ...(event.jobId ? ["events:" + event.jobId] : [])]) {
      const previous = (await this.read<Event[]>(name)) ?? [];
      await this.write(name, [entry, ...previous].slice(0, 512));
    }
  }
  async saveSlot(slot: Slot) {
    await this.write("worker:" + slot.id, slot);
  }
  async save(job: Job) {
    job.status = status(job);
    await this.write(key(job.id), job);
    if (job.status === "queued" || job.status === "running") {
      if (!this.live.has(job.id)) await this.tx.put("live:" + job.id, "1");
      this.live.set(job.id, job);
    } else {
      this.live.delete(job.id);
      await this.tx.remove("live:" + job.id);
    }
  }
  async getJob(id: string) {
    ensureHost(hostName(id));
    const job = this.live.get(id) ?? (await this.read<Job>(key(id)));
    ensureHost(job, "Unknown fleet run.", 404);
    return job;
  }
  async plan(job: Job) {
    const plan = await this.read<FleetPlan>("plan:" + job.id);
    ensureHost(plan, "Missing fleet plan.", 500);
    document(plan, job.digest);
    return plan;
  }
  async release(shard: Assignment, reason?: string, holdFailed = false) {
    const slot = this.workers.get(shard.worker!);
    ensureHost(
      slot?.active && slot.active.index === shard.index,
      "Worker journal is inconsistent.",
      500,
    );
    const { jobId, index } = slot.active;
    if (reason) {
      slot.active.quarantined = true;
      slot.controlRevision = revision();
      if (!holdFailed) shard.state = "blocked";
    } else delete slot.active;
    shard.updatedAt = this.now;
    shard.reason = reason;
    delete shard.expires;
    await this.event({
      jobId,
      index,
      worker: slot.id,
      action: reason
        ? "held"
        : shard.state === "reserved"
          ? "returned"
          : shard.state === "passed"
            ? "passed"
            : "failed",
    });
    await this.saveSlot(slot);
  }
  async cancel(job: Job, reason: "cancelled" | "expired" | "restored") {
    for (const shard of job.shards) {
      if (shard.state === "running") {
        await this.release(
          shard,
          "Execution may have changed the target. Inspect the device before releasing the worker.",
        );
      } else if (shard.state === "reserved" || shard.state === "queued") {
        if (shard.state === "reserved") await this.release(shard);
        shard.state = reason === "restored" ? "blocked" : "cancelled";
        shard.reason =
          reason === "restored"
            ? "Restored snapshot. Inspect the original run before submitting a new plan."
            : reason === "expired"
              ? "Run deadline elapsed."
              : "Cancelled by operator.";
        shard.updatedAt = this.now;
      }
    }
    await this.event({ action: reason, jobId: job.id });
    if (reason !== "expired") await invalidateIncidents(this.tx, job.id);
    job.status = reason === "restored" ? "blocked" : reason;
    await this.save(job);
    if (reason === "expired")
      await recordInterrupted(this.tx, summary(job, this.epoch), await this.plan(job));
  }
  async load(digest: string) {
    const restored = (await this.tx.get("restored")) === "pending";
    const stored = await this.tx.get("enrollment");
    this.recoveredAt = await this.read<number>("recoveredAt");
    // Journals restored by an older coordinator have no recovery epoch.
    // Only allow new plans in those journals to start a rerun chain.
    if (this.recoveredAt !== undefined)
      this.epoch = (await this.tx.get("rerunEpoch")) ?? "legacy-restored";
    ensureHost(
      !stored || restored || stored === digest,
      "Coordinator enrollment changed. Stop all replicas and reconfigure the fleet.",
      409,
    );
    if (!stored || restored) await this.tx.put("enrollment", digest);
    for (const id of await this.tx.keys("worker:")) {
      const slot = (await this.read<Slot>(id))!;
      this.workers.set(slot.id, slot);
      if (restored) {
        delete slot.invite;
        if (slot.link) slot.link = "revoked";
        delete slot.agent;
        delete slot.session;
        slot.draining = true;
        await this.saveSlot(slot);
      }
    }
    for (const member of this.enrollment)
      if (!this.workers.has(member.id)) this.workers.set(member.id, { id: member.id });
    for (const name of await this.tx.keys("live:")) {
      const job = await this.getJob(name.slice(5));
      this.live.set(job.id, job);
      if (restored || job.deadline <= this.now) {
        await this.cancel(job, restored ? "restored" : "expired");
        continue;
      }
      let dirty = false;
      for (const shard of job.shards) {
        if (shard.expires === undefined || shard.expires > this.now) continue;
        dirty = true;
        if (shard.state === "running") {
          await this.release(
            shard,
            "Worker lost after launch. Verify side effects before releasing this worker.",
          );
        } else if (shard.state === "reserved") {
          await this.release(shard);
          this.requeue(shard);
        } else throw Error("Invalid expiring assignment");
      }
      if (dirty) {
        await this.save(job);
        if (job.status === "blocked")
          await recordInterrupted(this.tx, summary(job, this.epoch), await this.plan(job));
      }
    }
    if (restored) {
      this.recoveredAt = this.now;
      await this.write("recoveredAt", this.now);
      this.epoch = randomUUID();
      await this.tx.put("rerunEpoch", this.epoch);
      for (const slot of this.workers.values()) {
        if (slot.active?.quarantined) slot.active.recoveryId = randomUUID();
        slot.controlRevision = revision();
        slot.draining = true;
        await this.saveSlot(slot);
      }
      await this.tx.remove("restored");
    }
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
    const old = await this.read<Job>(key(id));
    if (old) {
      ensureHost(old.digest === digest, "Run ID already belongs to another plan.", 409);
      return summary(old, this.epoch);
    }
    const recovered = this.recoveredAt;
    ensureHost(
      recovered === undefined ||
        (plan.createdAt > recovered && (!schedule || schedule.start > recovered)),
      "Choose a new plan and scheduling window after recovery.",
      409,
    );
    ensureHost(this.live.size < 64, "Active queue full.", 409);
    ensureHost(
      plan.deadline > this.now && plan.createdAt <= this.now + 30000,
      "Plan has expired or clocks disagree.",
      409,
    );
    ensureHost(!(await this.tx.get("submitted:" + digest)), "Plan already submitted.", 409);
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
      const previous = await this.read<number>("window:" + schedule.name);
      ensureHost(
        !previous || previous <= schedule.start,
        "Another run owns this scheduling window.",
        409,
      );
      await this.write("window:" + schedule.name, plan.deadline);
    }
    const job: Job = {
      id,
      epoch: this.epoch,
      rerunOf,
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
        updatedAt: this.now,
      })),
    };
    await this.event({ action: "submitted", jobId: id });
    await this.write("plan:" + id, plan);
    await this.tx.put("submitted:" + digest, id);
    await this.write("recent", [id, ...((await this.read<string[]>("recent")) ?? [])].slice(0, 50));
    await this.save(job);
    return summary(job, this.epoch);
  }
  // Submission, the successor link and both events commit together. Multiple
  // operator tabs can only start one successor of any given run, even when
  // the original reply is lost and a later confirmation has a new UUID.
  async rerun(action: Extract<HostAction, { action: "rerun" }>) {
    const { jobId, digest, requestId } = action;
    ensureHost(Object.keys(action).length === 4 && isHostId(requestId) && isHash(digest));
    const source = await this.getJob(jobId);
    ensureHost(source.digest === digest, "Run changed. Review the current plan.", 409);
    const id = "rerun-" + requestId;
    if (source.rerunJobId === id) return { ok: true, jobId: id };
    ensureHost(!(await this.tx.get(key(id))), "Rerun request already used.", 409);
    if (source.rerunJobId) return { ok: true, jobId: source.rerunJobId };
    ensureHost(
      !this.live.has(jobId) &&
        source.status !== "queued" &&
        source.status !== "running" &&
        source.prunedAt === undefined &&
        source.epoch === this.epoch,
      "Choose a completed run from the current coordinator with retained evidence.",
      409,
    );
    ensureHost(
      ![...this.workers.values()].some((w) => w.active?.jobId === jobId),
      "Inspect and release held assignments before rerunning.",
      409,
    );
    const plan = repeatPlan(source, await this.plan(source), this.now);
    await this.submit(id, plan, fingerprint(plan), undefined, source.id);
    source.rerunJobId = id;
    await this.write(key(jobId), source);
    await this.event({ action: "rerun", jobId });
    return { ok: true, jobId: id };
  }
  async snapshot(id?: string): Promise<HostSnapshot> {
    const jobs =
      id !== undefined
        ? [summary(await this.getJob(id), this.epoch)]
        : await Promise.all(
            [
              ...new Set([
                ...this.live.keys(),
                ...((await this.read<string[]>("recent")) ?? []),
                ...[...this.workers.values()].flatMap((w) => (w.active ? [w.active.jobId] : [])),
              ]),
            ].map(async (id) => summary(await this.getJob(id), this.epoch)),
          );
    const workers: HostWorker[] = [];
    for (const slot of this.workers.values()) {
      const member = this.enrollment.find((m) => m.id === slot.id);
      if (!member && !slot.active) continue;
      const pins = slot.pins;
      const work = pins
        ? [...this.live.values()].filter(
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
        targets: pins && validWorker(slot, this.now) ? [pins.target] : (member?.targets ?? []),
        mismatch: pins && !slot.active && work.length > 0 && matchingJobs?.length === 0,
        online: validWorker(slot, this.now),
        agent: agentStatus(slot, this.now),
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
      now: this.now,
      workers,
      incidents: await listIncidents(this.tx),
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
      !validWorker(slot, this.now) || slot.session === session,
      "Worker is already online in another process.",
      409,
    );
    // A lost poll reply can be recovered only by the same process and
    // only before launch. Replaying a reply never extends a reservation.
    if (slot.active && !slot.active.quarantined) {
      const { jobId, index } = slot.active;
      const job = await this.getJob(jobId);
      const shard = job.shards[index - 1];
      ensureHost(
        slot.session === session &&
          isDeepStrictEqual(slot.pins, pins) &&
          shard?.worker === slot.id &&
          shard.session === session &&
          shard.state === "reserved" &&
          shard.expires &&
          shard.expires > this.now &&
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
          plan: await this.plan(job),
        },
      };
    }
    slot.pins = {
      target: pins.target,
      projectDigest: pins.projectDigest,
      artifactDigest: pins.artifactDigest,
    };
    slot.session = session;
    slot.seenAt = this.now;
    await this.saveSlot(slot);
    if (slot.active?.quarantined) return { state: "quarantined" };
    if (slot.draining) return { state: "draining" };
    const resources = member.resources ?? [];
    if (
      [...this.workers.values()].some((w) =>
        w.active?.resources.some((name) => resources.includes(name)),
      )
    )
      return { state: "busy" };
    let mismatch = false;
    for (const job of [...this.live.values()].sort(
      (a, b) => a.deadline - b.deadline || a.createdAt - b.createdAt,
    )) {
      // A receipt that begins before plan creation cannot be verified.
      if (job.target !== pins.target || job.createdAt > this.now) continue;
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
        updatedAt: this.now,
        state: "reserved",
        startedAt: this.now,
        lease,
        session,
        slot: number,
        expires: this.now + workerLeaseMs,
        reason: undefined,
      });
      slot.active = { jobId: job.id, index: target.index, resources };
      await this.event({ action: "reserved", jobId: job.id, index: target.index, worker: slot.id });
      await this.saveSlot(slot);
      await this.save(job);
      return {
        state: "claimed",
        claim: {
          jobId: job.id,
          index: target.index,
          slot: number,
          lease,
          digest: job.digest,
          plan: await this.plan(job),
        },
      };
    }
    return { state: mismatch ? "mismatch" : "idle" };
  }
  async evidence(job: Job, index: number) {
    const shard = job.shards[index - 1];
    ensureHost(
      Number.isSafeInteger(index) && shard?.receipt && ["passed", "failed"].includes(shard.state),
      "No verified evidence for this shard.",
      404,
    );
    ensureHost(!job.prunedAt, "Verified report was removed by the retention policy.", 410);
    const report = await this.tx.get(reportKey(job.id, index));
    ensureHost(report, "Missing upstream report.", 500);
    return { receipt: shard.receipt, report };
  }
  async complete(job: Job, shard: Assignment, receipt: Receipt, report: Buffer) {
    ensureHost(
      receipt && receipt.slot === shard.slot && report?.length && report.length <= maxReport,
    );
    const plan = await this.plan(job);
    let verdict;
    let selected: Report["run"]["results"] = [];
    try {
      verdict = inspect(plan, plan.shards[shard.index - 1]!, receipt, report, {
        capture(rows) {
          selected = [...rows];
        },
      });
    } catch {
      throw new HostError("Evidence failed the original fleet checks.", 400);
    }
    ensureHost(verdict.tests.length === shard.tests, "Stored batch does not match its plan.", 500);
    const marker = "execution:" + sha(verdict.runId);
    const prior = await this.read<{ id: string; index: number }>(marker);
    if (prior) {
      const previous = prior.id === job.id ? job : await this.getJob(prior.id);
      const duplicate = previous.shards[prior.index - 1]!;
      duplicate.state = "blocked";
      delete duplicate.passedTests;
      duplicate.reason = "Upstream execution ID reused.";
      duplicate.updatedAt = this.now;
      await this.event({
        action: "invalidated",
        jobId: previous.id,
        index: duplicate.index,
        worker: duplicate.worker,
      });
      if (previous !== job) await this.save(previous);
      await this.release(shard, "Upstream execution ID reused. Inspect the original report.");
    } else {
      const { slot, startedAt, finishedAt, exitCode, planDigest, sha256, artifactDirectory } =
        receipt;
      shard.receipt = {
        slot,
        startedAt,
        finishedAt,
        exitCode,
        planDigest,
        sha256,
        artifactDirectory,
      };
      await this.write(marker, { id: job.id, index: shard.index });
      await this.tx.put(reportKey(job.id, shard.index), report.toString("base64"));
      shard.state = verdict.status;
      shard.passedTests = verifiedPassCount(verdict);
      await indexResults(this.tx, job.id, verdict);
      const unsafe =
        verdict.infrastructure ||
        selected.some((row) =>
          row.attempts.some(
            (attempt) => attempt.cleanup !== "complete" || attempt.secondaryErrors.length > 0,
          ),
        );
      await this.release(
        shard,
        unsafe ? "Review setup, cleanup and runner errors before releasing the worker." : undefined,
        unsafe,
      );
      await recordTiming(this.tx, job, plan);
    }
    await this.save(job);
    if (prior) {
      await invalidateIncidents(this.tx, prior.id);
      await invalidateIncidents(this.tx, job.id);
    } else await recordShard(this.tx, summary(job, this.epoch), plan, verdict, selected);
    return { state: shard.state };
  }
  async work(
    slot: Slot,
    action: HostAction & HostTicket & { session: string },
    payload?: { receipt: Receipt; report: Buffer },
  ) {
    const { session, index, jobId, lease } = action;
    const job = await this.getJob(jobId);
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
        shard.expires > this.now,
      "Assignment no longer live.",
      409,
    );
    slot.seenAt = shard.updatedAt = this.now;
    shard.expires = this.now + workerLeaseMs;
    await this.saveSlot(slot);
    if (action.action === "finish") {
      ensureHost(payload && shard.state === "running", "Launch was not confirmed.", 409);
      return this.complete(job, shard, payload.receipt, payload.report);
    }
    if (action.action === "begin") {
      ensureHost(shard.state === "reserved", "Launch permission is single use.", 409);
      shard.state = "running";
      await this.event({ action: "launched", jobId, index, worker: slot.id });
    } else if (action.action === "abandon") {
      if (shard.state === "running")
        await this.release(
          shard,
          "Execution interrupted. Inspect the target and saved local evidence.",
        );
      else {
        slot.draining = true;
        slot.controlRevision = revision();
        await this.release(shard);
        this.requeue(shard);
      }
    } else ensureHost(action.action === "renew");
    await this.save(job);
    if (job.status === "blocked")
      await recordInterrupted(this.tx, summary(job, this.epoch), await this.plan(job));
    return { state: shard.state };
  }
  async dispatch(
    worker: string | undefined,
    action: HostAction,
    payload?: { receipt: Receipt; report: Buffer },
  ) {
    if (worker !== undefined) {
      const slot = this.workers.get(worker);
      ensureHost(
        slot &&
          this.enrollment.some((m) => m.id === worker) &&
          "session" in action &&
          isHostId(action.session),
        "Worker is not authorized for this action.",
        403,
      );
      if (action.action === "agent") {
        const response = agentPing(slot, action, this.now);
        await this.saveSlot(slot);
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
        await this.saveSlot(slot);
        return { ok: true };
      }
      return this.work(slot, action, payload);
    }
    switch (action.action) {
      case "review": {
        const { id, jobId, owner, decision } = action;
        const item = await reviewIncident(
          this.tx,
          id,
          jobId,
          decision,
          owner,
          action.expectedOwner,
          action.expectedUpdatedAt,
        );
        await this.event({ action: decision, jobId, incident: id, owner });
        return item;
      }
      case "configure":
      case "invite": {
        const slot = this.workers.get(action.worker);
        ensureHost(slot, "Unknown worker.", 404);
        const result = manageWorker(slot, action, this.now);
        await this.saveSlot(slot);
        return result;
      }
      case "events": {
        if (action.jobId !== undefined) await this.getJob(action.jobId);
        return {
          events:
            (await this.read<Event[]>(action.jobId ? "events:" + action.jobId : "events")) ?? [],
        };
      }
      case "timing":
        return timingProfile(this.tx, action, this.epoch);
      case "status":
        return this.snapshot(action.jobId);
      case "inspect": {
        const job = await this.getJob(action.focus.jobId);
        return inspectCase(
          this.tx,
          job,
          await this.plan(job),
          action.focus,
          await this.evidence(job, action.focus.index),
        );
      }
      case "cases": {
        const job = await this.getJob(action.jobId);
        ensureHost(job.digest === action.digest, "Run changed.", 409);
        return publicCases(
          await this.plan(job),
          action.index,
          await this.evidence(job, action.index),
        );
      }
      case "rerun":
        return this.rerun(action);
      case "submit":
        return this.submit(action.jobId, action.plan, action.digest, action.schedule);
      case "manifest": {
        const job = await this.getJob(action.jobId);
        ensureHost(
          !job.prunedAt,
          "The coordinator copy was pruned. Use the archived release export.",
          410,
        );
        return { job: summary(job, this.epoch), plan: await this.plan(job) };
      }
      case "evidence":
        return this.evidence(await this.getJob(action.jobId), action.index);
      case "drain":
      case "enable":
      case "acknowledge": {
        const slot = this.workers.get(action.worker);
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
            const held = await this.getJob(action.jobId);
            ensureHost(
              held.shards[action.index - 1]?.updatedAt === action.expectedUpdatedAt,
              "Worker hold changed. Refresh before reviewing.",
              409,
            );
          }
          await this.event({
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
          if (action.action === "enable") canEnable(slot, this.now);
          slot.draining = action.action === "drain";
          await this.event({ action: action.action, worker: slot.id });
        }
        slot.controlRevision = revision();
        await this.saveSlot(slot);
        return { ok: true };
      }
      case "cancel": {
        const job = await this.getJob(action.jobId);
        ensureHost(
          action.digest === undefined || action.digest === job.digest,
          "Run changed. Refresh before cancelling.",
          409,
        );
        ensureHost(this.live.has(job.id), "Run is already terminal.", 409);
        await this.cancel(job, "cancelled");
        return summary(job, this.epoch);
      }
      default:
        throw new HostError("Unknown operator action.", 403);
    }
  }
}

// Offline maintenance. Stale replicas fail the digest check on their next
// operation. Refuse to discard a live session or an unresolved hold.
export async function reconfigureHost(storage: HostStorage, config: HostConfig) {
  return storage.transaction(async (tx) => {
    ensureHost(
      !(await tx.get("restored")) && (await tx.keys("live:")).length === 0,
      "Recover or finish all runs before changing enrollment.",
      409,
    );
    const now = await tx.now();
    for (const key of await tx.keys("worker:")) {
      const slot = parse<Slot>(await tx.get(key))!;
      ensureHost(
        !slot.active && !validWorker(slot, now),
        "Stop workers and review outstanding holds before changing enrollment.",
        409,
      );
      await tx.remove(key);
    }
    const queue = new Queue(tx, now, config.workers);
    for (const w of config.workers)
      await queue.saveSlot({ id: w.id, draining: true, controlRevision: revision() });
    await tx.put("enrollment", enrollmentDigest(config.workers, config));
    await queue.event({ action: "reconfigured" });
  });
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
      const queue = new Queue(tx, await tx.now(), workers);
      await queue.load(digest);
      if (action.action === "pair") {
        const slot = queue.workers.get(action.worker);
        ensureHost(
          slot &&
            credentialHash &&
            ![...queue.workers.values()].some((v) => v.link === action.proof),
          "Invalid invitation.",
          401,
        );
        pairWorker(slot, credentialHash, action.proof, await tx.now());
        await queue.saveSlot(slot);
        return { ok: true };
      }
      if (worker && credentialHash) worker = checkWorker(queue.workers, worker, credentialHash);
      return queue.dispatch(worker, action, payload);
    });
}
