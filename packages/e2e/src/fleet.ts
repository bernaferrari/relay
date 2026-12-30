import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { randomUUID } from "node:crypto";
import { atomicJson } from "./import-run.js";
import { UnconfirmedWorkerExit } from "./host-execution-group.js";
import { runE2EProject } from "./run-project.js";
import { maxReport } from "./host-model.js";
import {
  distribute,
  fingerprint,
  forecast,
  planShards,
  priority,
  projectInventory,
  runnerVersion,
  selected,
  sha,
  treeDigest,
  type FleetPlan,
} from "./fleet-plan.js";
import {
  evidence,
  inspect,
  part,
  readEvidence,
  readPlan,
  timingHistory,
  verifyPlan,
} from "./fleet-report.js";
import { checkFleetSpace, minimumFreeMiB } from "./fleet-space.js";

type Inputs = {
  run: string;
  project: string;
  artifact: string;
  target: string;
  trust: "trusted-project";
};
type PlanInputs = Inputs & {
  portable?: boolean;
  deadline?: number;
  minimumTests?: number;
  selectionDigest?: string;
  machines: number;
  batch: number;
  minutes: number;
  estimateSeconds: number;
  previous?: string;
  scheduleTiming?: {
    reserveMs: number;
    overheadMs: number;
    load: (projectDigest: string) => Promise<{ byHash: Map<string, number>; overheadMs: number }>;
  };
};
type WorkerInputs = Inputs & {
  delivery?: { plan: string; digest: string };
  /** A coordinator has already reserved this one shard on this login. */
  host?: {
    index: number;
    digest: string;
    environment: NodeJS.ProcessEnv;
    discover: () => Promise<{ inventoryDigest: string; idsDigest: string; grep?: string }>;
    beforeLaunch: () => Promise<void>;
  };
  slot: number;
  signal: AbortSignal;
  onProgress?: (index: number, state: string) => void;
  verifyDispatch?: (planDigest: string) => Promise<void>;
};

async function pins(options: Inputs) {
  if (options.trust !== "trusted-project") throw new Error("Explicit project trust required");
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(options.target))
    throw new Error("Select a single target by name");
  const root = await realpath(options.project);
  const artifact = await realpath(options.artifact);
  if (
    (options.target.toLowerCase() === "macos" || artifact.endsWith(".app")) &&
    (!artifact.endsWith(".app") ||
      !(await stat(artifact)).isDirectory() ||
      !(await stat(join(artifact, "Contents/Info.plist"))).isFile())
  )
    throw new Error("Supply a macOS .app bundle as the artifact");
  return {
    target: options.target,
    projectDigest: await treeDigest(root, true),
    artifactDigest: await treeDigest(artifact),
  };
}

async function outputDirectory(options: Inputs) {
  const run = join(await realpath(dirname(resolve(options.run))), basename(resolve(options.run)));
  for (const source of [options.project, options.artifact]) {
    const path = await realpath(source);
    if (run === path || run.startsWith(path + sep))
      throw new Error("Keep fleet output outside pinned inputs");
  }
  return run;
}

export async function createFleet(options: PlanInputs) {
  const createdAt = Date.now();
  const { machines, minutes, batch, estimateSeconds } = options;
  const minimumTests = options.minimumTests ?? 1;
  if (!Number.isSafeInteger(minimumTests) || minimumTests < 1 || minimumTests > 10000)
    throw Error("Choose a minimum of 1 to 10,000 tests.");
  if (
    options.selectionDigest !== undefined &&
    (typeof options.selectionDigest !== "string" || !/^[a-f0-9]{64}$/.test(options.selectionDigest))
  )
    throw Error("Expected a reviewed selection digest of 64 lowercase hexadecimal characters.");
  if (
    options.deadline !== undefined &&
    (!Number.isSafeInteger(options.deadline) || options.deadline <= createdAt)
  )
    throw Error("The planning window has expired or is invalid.");
  if (
    ![machines, minutes, batch, estimateSeconds].every((n) => Number.isInteger(n) && n > 0) ||
    machines > 128 ||
    minutes > 1440 ||
    batch > 10000 ||
    estimateSeconds > 86400
  )
    throw new Error("Invalid fleet size or duration");
  const deadline = Math.min(createdAt + minutes * 60000, options.deadline ?? Infinity);
  function checkTime() {
    if (Date.now() >= deadline)
      throw Error("The planning window expired. No assignments were published.");
  }
  const run = await outputDirectory(options);
  const identity = await pins(options);
  checkTime();
  const inventory = await projectInventory(
    options.project,
    options.target,
    await realpath(options.artifact),
  );
  const timing = options.scheduleTiming;
  // An explicit private report overrides rolling estimates and already
  // apportions measured overhead to each test.
  const history = options.previous
    ? await timingHistory(options.previous, options.target)
    : undefined;
  const profile = timing && !history ? await timing.load(identity.projectDigest) : undefined;
  const selection = await planShards(
    (index, total) => {
      checkTime();
      return inventory(index, total);
    },
    {
      target: options.target,
      minimumTests,
      selectionDigest: options.selectionDigest,
      batch,
      machines,
      estimateMs: estimateSeconds * 1000,
      history,
      profile:
        profile && timing
          ? { byHash: profile.byHash, overheadMs: Math.max(profile.overheadMs, timing.overheadMs) }
          : undefined,
    },
  );
  const plan: FleetPlan = {
    ...(options.portable
      ? {
          version: 2 as const,
          transport: "artifacts" as const,
          cycleId: randomUUID(),
          assignment: distribute({ machines, shards: selection.shards }).assignment,
        }
      : { version: 1 as const }),
    runner: runnerVersion,
    ...identity,
    ...selection,
    ...(timing && {
      timing: {
        reserveMs: timing.reserveMs,
        learnedTests: selection.shards
          .flatMap((s) => s.ids)
          .filter((id) => history?.has(id) || profile?.byHash.has(fingerprint(id))).length,
      },
    }),
    machines,
    createdAt,
    deadline,
  };
  const digest = fingerprint(plan);
  verifyPlan(plan, digest);
  if (fingerprint(await pins(options)) !== fingerprint(identity))
    throw Error("Project or build changed during planning. No assignments were published.");
  checkTime();
  await mkdir(run, { mode: 0o700 });
  await atomicJson(join(run, "plan.json"), { plan, digest });
  return {
    ...forecast(plan),
    digest,
    deadline: new Date(plan.deadline).toISOString(),
    ...(plan.version === 2
      ? { transport: plan.transport, slots: [...new Set(plan.assignment)].sort((a, b) => a - b) }
      : {}),
  };
}

/** mkdir is the only arbitration primitive. A crash leaves a visible claim, never a silent retry. */
export async function claim(directory: string) {
  try {
    await mkdir(directory, { mode: 0o700 });
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

async function reserve<T>(directory: string, fn: () => Promise<T>, heartbeat = false) {
  if (!(await claim(directory))) throw new Error("Occupied worker lock at " + directory);
  const record = join(directory, "worker.json");
  const startedAt = Date.now();
  const announce = () => atomicJson(record, { pid: process.pid, startedAt, seenAt: Date.now() });
  await announce();
  // A worker's presence is advisory. Even if the share goes away, never use a
  // missing heartbeat as authorization to repeat work with side effects.
  let writing: Promise<void> | undefined;
  const timer = heartbeat
    ? setInterval(() => {
        if (!writing)
          writing = announce()
            .catch(() => {})
            .finally(() => {
              writing = undefined;
            });
      }, 5000)
    : undefined;
  let release = true;
  try {
    return await fn();
  } catch (error) {
    // An unreachable coordinator cannot protect this login from a second
    // local process. Leave both claims visible until a human checks the Mac.
    release = !(error instanceof UnconfirmedWorkerExit);
    throw error;
  } finally {
    clearInterval(timer);
    await writing;
    if (release) {
      await unlink(record);
      await rmdir(directory);
    }
  }
}

async function workerDiscovery(options: WorkerInputs, artifact: string) {
  if (options.host) {
    const { inventoryDigest, idsDigest, grep } = await options.host.discover();
    return { inventoryDigest, grep, shardDigest: () => Promise.resolve(idsDigest) };
  }
  const { project, target } = options;
  const inventory = await projectInventory(project, target, artifact);
  return {
    inventoryDigest: fingerprint(await inventory()),
    shardDigest: async (index: number, total: number) =>
      fingerprint(selected(await inventory(index, total), target)),
  };
}

export async function workFleet(options: WorkerInputs) {
  const { target, slot, signal, delivery, host } = options;
  if (options.trust !== "trusted-project") throw new Error("Explicit project trust required");
  const run = delivery ? await outputDirectory(options) : await realpath(options.run);
  const plan = await readPlan(delivery?.plan ?? run);
  const planDigest = fingerprint(plan);
  if (delivery ? plan.version !== 2 || delivery.digest !== planDigest : plan.version !== 1)
    throw Error(
      "For portable work supply the original --plan and matching --digest. Shared plans use --run only.",
    );
  if (
    host &&
    (delivery ||
      plan.version !== 1 ||
      host.digest !== planDigest ||
      !Number.isInteger(host.index) ||
      !plan.shards.some((shard) => shard.index === host.index))
  )
    throw Error("Wrong coordinator shard or plan.");
  await options.verifyDispatch?.(planDigest);
  if (plan.failureSource && !host) throw Error("Failure reruns require a coordinator grant.");
  if (target !== plan.target || !Number.isInteger(slot) || slot < 1 || slot > plan.machines)
    throw new Error("Wrong target or machine slot");
  signal.throwIfAborted();
  if (Date.now() >= plan.deadline) throw new Error("Run expired");
  const minimum = minimumFreeMiB(process.env.RELAY_FLEET_MIN_FREE_MIB);
  if (minimum) await checkFleetSpace(options.project, delivery ? dirname(run) : run, minimum);
  const local = join(homedir(), ".relay");
  await mkdir(local, { recursive: true, mode: 0o700 });
  if (plan.version === 2) {
    if (!plan.assignment.includes(slot))
      throw Error("No work for this slot. Use the slots returned by plan.");
    await mkdir(run, { mode: 0o700 });
    await atomicJson(join(run, "plan.json"), { plan, digest: planDigest });
    await atomicJson(join(run, "assignment.json"), { planDigest, slot });
  }
  return reserve(join(local, "desktop-worker.lock"), () =>
    reserve(
      join(run, "slot-" + slot),
      async () => {
        const identity = await pins(options);
        if (
          identity.projectDigest !== plan.projectDigest ||
          identity.artifactDigest !== plan.artifactDigest
        )
          throw new Error("Worker inputs differ from the planned project or build");
        if (plan.version === 2) {
          // Keep across fresh checkouts on this login. Disconnected machines
          // require one CI invocation per slot, with job retries disabled.
          const ledger = join(local, "portable-claims");
          await mkdir(ledger, { recursive: true, mode: 0o700 });
          if (minimum) await checkFleetSpace(options.project, run, minimum);
          if (!(await claim(join(ledger, planDigest + "-" + slot))))
            throw Error(
              "This login already claimed the portable assignment. Inspect the first attempt.",
            );
        }
        const artifact = await realpath(options.artifact);
        const discovery = await workerDiscovery(options, artifact);
        if (
          !!discovery.grep !== !!plan.failureSource ||
          discovery.inventoryDigest !== plan.inventoryDigest
        )
          throw new Error("Local E2E selection changed");
        let completed = 0,
          failed = 0;
        for (const shard of priority(plan)) {
          if (host && host.index !== shard.index) continue;
          if (plan.version === 2 && plan.assignment[shard.index - 1] !== slot) continue;
          // Finish publishing earlier receipts before checking the next claim.
          if (minimum) await checkFleetSpace(options.project, run, minimum);
          signal.throwIfAborted();
          const dir = part(run, shard.index);
          if (Date.now() >= plan.deadline) throw new Error("Run expired");
          if (!(await claim(dir))) {
            if (host) throw Error("Coordinator output already contains a claim");
            if (plan.version === 2) throw Error("Portable output already contains a claim");
            continue;
          }
          const startedAt = Date.now();
          await atomicJson(join(dir, "owner.json"), { planDigest, slot, startedAt });
          options.onProgress?.(shard.index, "running");
          const total = plan.shards.length;
          const idsDigest = await discovery.shardDigest(shard.index, total);
          if (idsDigest !== fingerprint(shard.ids))
            throw new Error("Local shard selection changed");
          // Discovery executes trusted project code. Recheck both inputs and
          // the plan before allowing a shard to interact with the desktop.
          if (fingerprint(await pins({ ...options, artifact })) !== fingerprint(identity))
            throw new Error("Project or build changed since discovery");
          if (fingerprint(await readPlan(run)) !== planDigest)
            throw new Error("Plan changed since discovery");
          // Upstream requires project-relative output. Keep screenshots, traces, video and
          // stored sessions on this host and publish only the upstream report to the pool.
          const project = await realpath(options.project);
          const localOutput = join(project, ".relay");
          await mkdir(localOutput, { recursive: true, mode: 0o700 });
          if ((await realpath(localOutput)) !== localOutput)
            throw new Error("Do not symlink .relay");
          const output = await mkdtemp(join(localOutput, "fleet-"));
          const artifactDirectory = relative(project, output);
          await atomicJson(join(dir, "owner.json"), {
            planDigest,
            slot,
            startedAt,
            artifactDirectory,
          });
          await options.verifyDispatch?.(planDigest);
          signal.throwIfAborted();
          const remaining = plan.deadline - Date.now();
          if (remaining <= 0) throw new Error("Run expired");
          const result = await runE2EProject({
            projectRoot: options.project,
            fleetArtifact: artifact,
            trust: options.trust,
            signal,
            ...(host ? { environment: host.environment, beforeLaunch: host.beforeLaunch } : {}),
            args: [
              "--target",
              target,
              ...(discovery.grep ? ["--grep", discovery.grep] : []),
              "--shard",
              discovery.grep ? "1/1" : shard.index + "/" + total,
              "--workers",
              "1",
              "--retries",
              "0",
              "--output",
              artifactDirectory,
              "--max-duration",
              String(remaining),
            ],
          });
          signal.throwIfAborted();
          if (result.exitCode === null) throw new Error("E2E terminated without an exit code");
          const report = join(output, "report.json");
          const bytes = await (host ? readEvidence(report, maxReport) : readFile(report)).catch(
            () => {
              throw new Error(
                "E2E exited " +
                  result.exitCode +
                  (host ? " without a readable report on slot " : " without a report on slot ") +
                  slot +
                  " in " +
                  artifactDirectory,
              );
            },
          );
          const after = await pins(options);
          if (fingerprint(after) !== fingerprint(identity))
            throw new Error("Project or build changed during execution");
          const receipt = {
            slot,
            artifactDirectory,
            startedAt,
            finishedAt: Date.now(),
            exitCode: result.exitCode,
            planDigest,
            sha256: sha(bytes),
          };
          const checked = inspect(plan, shard, receipt, bytes);
          await writeFile(evidence(dir), bytes, { flag: "wx", mode: 0o600 });
          await atomicJson(join(dir, "result.json"), receipt);
          options.onProgress?.(shard.index, checked.status);
          completed++;
          if (checked.status === "failed") failed++;
          if (!host && result.exitCode > 1)
            throw new Error("E2E infrastructure failure, see shard " + shard.index);
        }
        return { slot, completed, failed };
      },
      true,
    ),
  );
}
