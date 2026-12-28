import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { interruptedTransport, leaseTime, watchAssignment } from "./host-execution-lease.js";
import { executeHostShard } from "./host-execution.js";
import { type HostCall } from "./host-http.js";
import {
  type HostClaim,
  type HostJob,
  type HostSnapshot,
  HostError,
  ensureHost,
  isHostId,
  hostName,
  workerLeaseMs,
} from "./host-model.js";
import { type FleetPlan, treeDigest } from "./fleet-plan.js";
import { inspect, part, verifyPlan, type Receipt, reportFleet } from "./fleet-report.js";
import { writeFleetJUnit } from "./fleet-junit.js";
import { investigateFleet } from "./fleet-investigate.js";
import { atomicJson } from "./import-run.js";

type WorkerInput = {
  project: string;
  artifact: string;
  directory: string;
  target: string;
  isolation: "workspace" | "dedicated";
  trust: "trusted-project";
  watch: boolean;
  signal: AbortSignal;
  onEvent?: (event: { state: string; jobId?: string; index?: number }) => void;
};
type Poll =
  | { state: "claimed"; claim: HostClaim; replayed?: boolean }
  | { state: "idle" | "mismatch" | "busy" | "quarantined" | "draining" };

async function execute(
  call: HostCall,
  input: WorkerInput,
  session: string,
  claim: HostClaim,
  started: ReturnType<typeof leaseTime>,
  replayed: boolean,
) {
  const { jobId, index, lease, slot, plan, digest } = claim;
  ensureHost(
    hostName(jobId) &&
      isHostId(lease) &&
      Number.isSafeInteger(index) &&
      plan?.target === input.target,
  );
  verifyPlan(plan, digest);
  const grant = { jobId, index, lease, session };
  const assignment = watchAssignment(call, grant, input.signal, started, plan.deadline, () =>
    input.onEvent?.({ jobId, index, state: "retrying" }),
  );
  let confirmed = false;
  try {
    await assignment.accept(replayed);
    input.onEvent?.({ jobId, index, state: "reserved" });
    const { receipt, report } = await executeHostShard({
      project: input.project,
      artifact: input.artifact,
      target: input.target,
      directory: join(input.directory, jobId + "-" + index + "-" + randomUUID()),
      trust: input.trust,
      isolation: input.isolation,
      signal: assignment.signal,
      plan,
      digest,
      index,
      slot,
      beforeLaunch: async () => {
        await assignment.begin();
        input.onEvent?.({ jobId, index, state: "running" });
      },
    });
    const state = await assignment.finish(receipt, report);
    confirmed = true;
    input.onEvent?.({ jobId, index, state });
    return state;
  } finally {
    await assignment.stop();
    if (!confirmed) await call({ action: "abandon", ...grant }).catch(() => {});
  }
}

export async function workHost(call: HostCall, input: WorkerInput) {
  input.signal.throwIfAborted();
  ensureHost(
    input.trust === "trusted-project" && ["workspace", "dedicated"].includes(input.isolation),
    "Review and trust your local project first.",
  );
  const session = randomUUID();
  let completed = 0,
    failed = 0,
    connected = false;
  const project = await realpath(input.project),
    artifact = await realpath(input.artifact);
  await mkdir(input.directory, { mode: 0o700, recursive: true });
  const directory = await realpath(input.directory);
  ensureHost(
    [project, artifact].every((src) => directory !== src && !directory.startsWith(src + sep)),
    "Keep local receipts outside the project and build.",
  );
  const pins = {
    target: input.target,
    projectDigest: await treeDigest(project, true),
    artifactDigest: await treeDigest(artifact),
  };
  let previous = "",
    failures = 0,
    waitingForSession = false;
  try {
    for (;;) {
      input.signal.throwIfAborted();
      const started = leaseTime();
      let reply: Poll;
      try {
        reply = await call<Poll>({ action: "poll", session, pins }, input.signal);
      } catch (error) {
        input.signal.throwIfAborted();
        // A supervisor may have restarted the worker before the former
        // session expired. Wait once. Never take over a healthy process.
        if (
          input.watch &&
          !connected &&
          !waitingForSession &&
          error instanceof HostError &&
          error.status === 409
        ) {
          waitingForSession = true;
          input.onEvent?.({ state: "waiting-for-session" });
          await sleep(workerLeaseMs + 1000, undefined, { signal: input.signal });
          continue;
        }
        if (!interruptedTransport(error) || (!input.watch && failures >= 3)) throw error;
        if (previous !== "disconnected") input.onEvent?.({ state: "disconnected" });
        previous = "disconnected";
        // Keep the same session across uncertain polls. The coordinator
        // only redelivers reservations that have never received launch.
        await sleep(250 * 2 ** Math.min(failures++, 5), undefined, { signal: input.signal });
        continue;
      }
      failures = 0;
      connected = true;
      if (reply.state === "claimed") {
        const verdict = await execute(
          call,
          { ...input, project, artifact, directory },
          session,
          reply.claim,
          started,
          reply.replayed === true,
        );
        completed++;
        if (verdict === "failed") failed++;
        previous = "";
        continue;
      }
      ensureHost(
        ["idle", "busy", "mismatch", "quarantined", "draining"].includes(reply.state),
        "Unexpected coordinator state.",
      );
      if (previous !== reply.state) input.onEvent?.({ state: reply.state });
      previous = reply.state;
      if (reply.state === "quarantined")
        throw Error("Worker held. Inspect the affected run, process and target.");
      if (!input.watch || reply.state === "draining")
        return { state: reply.state, completed, failed };
      await sleep(2500, undefined, { signal: input.signal });
    }
  } finally {
    if (connected) await call({ action: "leave", session }).catch(() => {});
  }
}

/** Download the original signed-off plan and recheck raw evidence locally.
 * Only publish from a stable snapshot so cancellation or blocked evidence
 * cannot become a green CI verdict. */
export async function exportHost(call: HostCall, jobId: string, out: string, previous?: string) {
  const { job, plan } = await call<{ job: HostJob; plan: FleetPlan }>({
    action: "manifest",
    jobId,
  });
  ensureHost(job.id === jobId && plan.version === 1 && job.shards.length === plan.shards.length);
  verifyPlan(plan, job.digest);
  const manifest = JSON.stringify(job);
  async function checkSnapshot() {
    const last = await call<HostSnapshot>({ action: "status", jobId });
    ensureHost(
      last.jobs.length === 1 && JSON.stringify(last.jobs[0]) === manifest,
      "Run changed during export. Retry with a fresh snapshot.",
      409,
    );
  }
  // The output is a release gate. Keep even the HTML and XML private until
  // the coordinator confirms that the evidence survived rendering.
  const stage = await mkdtemp(join(dirname(out), ".relay-export-"));
  try {
    for (const shard of plan.shards) {
      const record = job.shards[shard.index - 1];
      ensureHost(record?.index === shard.index);
      if (record.state !== "passed" && record.state !== "failed") continue;
      const { receipt, report } = await call<{ receipt: Receipt; report: string }>({
        action: "evidence",
        jobId,
        index: shard.index,
      });
      const bytes = Buffer.from(report, "base64");
      const checked = inspect(plan, shard, receipt, bytes);
      ensureHost(checked.status === record.state, "Run and uploaded evidence disagree.");
      const dir = part(stage, shard.index);
      await mkdir(dir, { mode: 0o700 });
      await writeFile(join(dir, "report.json"), bytes, { flag: "wx", mode: 0o600 });
      const { slot, startedAt, planDigest, artifactDirectory } = receipt;
      await atomicJson(join(dir, "owner.json"), { slot, startedAt, planDigest, artifactDirectory });
      await atomicJson(join(dir, "result.json"), receipt);
    }
    await checkSnapshot();
    await atomicJson(join(stage, "host.json"), job);
    await atomicJson(join(stage, "plan.json"), { plan, digest: job.digest });
    const summary = await reportFleet(stage, join(stage, "index.html"), job.digest);
    const junit = await writeFleetJUnit(stage, join(stage, "junit.xml"), job.digest);
    ensureHost(
      junit.status === summary.status &&
        (summary.status === "incomplete" || summary.status === job.status),
      "Gate and coordinator disagree.",
      409,
    );
    const findings = await investigateFleet(stage, previous);
    await atomicJson(join(stage, "findings.json"), findings);
    const summaryFile = join(out, "summary.json");
    const details = JSON.parse(await readFile(summary.summaryFile, "utf8"));
    await atomicJson(summary.summaryFile, { ...details, summaryFile });
    await checkSnapshot();

    // POSIX rename can replace a pre-existing empty directory. Exclusively
    // reserve the destination first, then replace our empty reservation.
    await mkdir(out, { mode: 0o700 });
    await rename(stage, out);
    return { job: jobId, ...summary, summaryFile };
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}
