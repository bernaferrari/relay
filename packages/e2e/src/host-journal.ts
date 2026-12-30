import { revision, validWorker, enrollmentDigest, type Slot, type Event } from "./host-workers.js";
import type { HostConfig } from "./host-config.js";
import { randomUUID } from "node:crypto";
import { sha, type FleetPlan } from "./fleet-plan.js";
import { document, status, type Assignment, type Job } from "./host-job.js";
import type { HostStorage, HostTransaction } from "./host-storage.js";
import { type Enrollment, type Schedule, ensureHost, hostName } from "./host-model.js";

const key = (id: string) => "job:" + id;
const reportKey = (id: string, index: number) => "report:" + id + ":" + index;
const json = JSON.stringify;
const parse = <T>(value: string | undefined): T | undefined =>
  value === undefined ? undefined : (JSON.parse(value) as T);

/** A transaction-local view of one coordinator operation. A new journal is
 * constructed inside each storage.transaction callback. Neither the worker
 * cache nor the live job index survives a commit or rollback. */
export class HostJournal {
  epoch?: string;
  recoveredAt?: number;
  readonly workers = new Map<string, Slot>();
  readonly live = new Map<string, Job>();
  constructor(
    readonly tx: HostTransaction,
    readonly now: number,
  ) {}
  private async read<T>(id: string) {
    return parse<T>(await this.tx.get(id));
  }
  private async write(id: string, value: unknown) {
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

  async open(digest: string, enrollment: Enrollment[]) {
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
    for (const member of enrollment)
      if (!this.workers.has(member.id)) this.workers.set(member.id, { id: member.id });

    return restored;
  }
  async *liveJobs() {
    for (const name of await this.tx.keys("live:")) {
      const job = await this.getJob(name.slice(5));
      this.live.set(job.id, job);

      yield job;
    }
  }
  async finishRecovery() {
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
  async recent() {
    return (await this.read<string[]>("recent")) ?? [];
  }
  async events(jobId?: string) {
    if (jobId !== undefined) await this.getJob(jobId);
    return (await this.read<Event[]>(jobId ? "events:" + jobId : "events")) ?? [];
  }
  storedJob(id: string) {
    return this.read<Job>(key(id));
  }
  async hasSubmission(digest: string) {
    return !!(await this.tx.get("submitted:" + digest));
  }
  async reserveWindow(schedule: Schedule, deadline: number) {
    const previous = await this.read<number>("window:" + schedule.name);
    ensureHost(
      !previous || previous <= schedule.start,
      "Another run owns this scheduling window.",
      409,
    );
    await this.write("window:" + schedule.name, deadline);
  }
  async submit(job: Job, plan: FleetPlan) {
    const { id, digest } = job;
    await this.event({ action: "submitted", jobId: id });
    await this.write("plan:" + id, plan);
    await this.tx.put("submitted:" + digest, id);
    await this.write("recent", [id, ...(await this.recent())].slice(0, 50));
    await this.save(job);
  }
  async linkRerun(source: Job) {
    await this.write(key(source.id), source);
    await this.event({ action: "rerun", jobId: source.id });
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

  /** The unique execution marker and report bytes share the shard transaction. */
  async storeReport(runId: string, id: string, index: number, report: Buffer) {
    const marker = "execution:" + sha(runId);
    const prior = await this.read<{ id: string; index: number }>(marker);
    if (prior) return prior;
    await this.write(marker, { id, index });
    await this.tx.put(reportKey(id, index), report.toString("base64"));
    return undefined;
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
    const journal = new HostJournal(tx, now);
    for (const w of config.workers)
      await journal.saveSlot({ id: w.id, draining: true, controlRevision: revision() });
    await tx.put("enrollment", enrollmentDigest(config.workers, config));
    await journal.event({ action: "reconfigured" });
  });
}
