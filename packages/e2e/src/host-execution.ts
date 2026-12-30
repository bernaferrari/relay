import { fork } from "node:child_process";
import { lstat, mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { atomicJson } from "./import-run.js";
import { watchProcessGroup } from "./host-execution-group.js";
import { workFleet } from "./fleet.js";
import { maxReport } from "./host-model.js";
import { type FleetPlan } from "./fleet-plan.js";
import { evidence, inspect, part, readEvidence, type Receipt, verifyPlan } from "./fleet-report.js";

export type HostShardInput = {
  plan: FleetPlan;
  digest: string;
  index: number;
  slot: number;
  project: string;
  artifact: string;
  target: string;
  directory: string;
  trust: "trusted-project";
  signal: AbortSignal;
  beforeLaunch: () => Promise<void>;
  isolation: "workspace" | "dedicated";
};

type Digests = { inventoryDigest: string; idsDigest: string; grep?: string };
function discover(input: HostShardInput, environment: NodeJS.ProcessEnv): Promise<Digests> {
  const { project, target, artifact, plan, index, signal } = input;
  signal.throwIfAborted();
  const ts = import.meta.url.endsWith(".ts");
  const entry = new URL(
    ts ? "./host-execution-discover.ts" : "./host-execution-discover.js",
    import.meta.url,
  );
  return new Promise((resolveDiscovery, reject) => {
    const child = fork(entry, [project, target, artifact, String(index), input.directory], {
      cwd: project,
      detached: process.platform !== "win32",
      env: environment,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      execArgv: ts ? ["--import", import.meta.resolve("tsx")] : [],
    });
    let message: Digests | undefined;
    let messages = 0;
    const group = watchProcessGroup(child);
    const cancel = () => (group ? group.cancel() : child.kill("SIGKILL"));
    signal.addEventListener("abort", cancel, { once: true });
    child.on("message", (data: Digests) => {
      messages++;
      message = data;
    });
    child.once("error", () => {
      signal.removeEventListener("abort", cancel);
      reject(Error("Could not launch isolated test discovery."));
    });
    child.once("close", async (code) => {
      signal.removeEventListener("abort", cancel);
      const error = await group?.settled();
      if (error) return reject(error);
      if (signal.aborted) reject(signal.reason);
      else if (
        code !== 0 ||
        messages !== 1 ||
        !message ||
        (plan.failureSource
          ? typeof message.grep !== "string" ||
            !message.grep.startsWith("^(?:") ||
            Buffer.byteLength(message.grep) > 64 * 1024
          : message.grep !== undefined) ||
        ![message.inventoryDigest, message.idsDigest].every(
          (hash) => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash),
        )
      )
        reject(Error("Could not verify the coordinator shard's test selection."));
      else resolveDiscovery(message);
    });
    if (signal.aborted) cancel();
  });
}

// Give trusted test code just its local runtime environment, never a copy of
// the coordinator process's secrets, Node preloads, or proxy credentials.
function allowedEnvironment() {
  const env: NodeJS.ProcessEnv = {};
  for (const key of [
    "PATH",
    "USER",
    "LOGNAME",
    "SHELL",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TZ",
    "TERM",
    "HOME",
    "TMPDIR",
    "TMP",
    "TEMP",
    "DISPLAY",
    "WAYLAND_DISPLAY",
    "XDG_RUNTIME_DIR",
    "PLAYWRIGHT_BROWSERS_PATH",
    "NODE_EXTRA_CA_CERTS",
    "RELAY_QA_LAB_WORKER",
  ]) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

async function removeWorkspace(home: string, original: { dev: number; ino: number }) {
  // Only remove a directory created by this invocation. Never follow a
  // substituted link, or touch test artifacts in the project checkout.
  const current = await lstat(home);
  if (
    !current.isDirectory() ||
    current.dev !== original.dev ||
    current.ino !== original.ino ||
    (await realpath(home)) !== home
  )
    throw Error("Workspace was replaced. Inspect the worker before resuming.");
  await rm(home, { recursive: true, maxRetries: 3, retryDelay: 100 });
}

async function withEnvironment<T>(
  input: HostShardInput,
  fn: (env: NodeJS.ProcessEnv) => Promise<T>,
) {
  const env = allowedEnvironment();
  if (input.isolation === "dedicated") return fn(env);
  // Keep the temporary path short for macOS and Chromium IPC socket names.
  const home = await mkdtemp(join(await realpath(tmpdir()), "relay-home-"));
  const original = await lstat(home);
  try {
    const paths = {
      TMPDIR: join(home, "tmp"),
      XDG_CACHE_HOME: join(home, ".cache"),
      XDG_CONFIG_HOME: join(home, ".config"),
      XDG_DATA_HOME: join(home, ".local", "share"),
      XDG_STATE_HOME: join(home, ".local", "state"),
      RELAY_FLEET_USER_DATA: join(home, "app-data"),
    };
    for (const path of Object.values(paths)) await mkdir(path, { recursive: true, mode: 0o700 });
    return await fn({
      ...env,
      ...paths,
      HOME: home,
      CFFIXED_USER_HOME: home,
      TMP: paths.TMPDIR,
      TEMP: paths.TMPDIR,
    });
  } finally {
    await removeWorkspace(home, original);
  }
}

/** Run just the single coordinator grant. A crash or ambiguous launch leaves
 * the local directory in place for inspection and never falls through to a
 * second assignment. The login-wide worker lock stays in the real home. */
export async function executeHostShard(
  input: HostShardInput,
): Promise<{ receipt: Receipt; report: Buffer }> {
  input.signal.throwIfAborted();
  const { index, slot, digest, trust, target, beforeLaunch, isolation } = input;
  const plan = structuredClone(input.plan);
  verifyPlan(plan, digest);
  const shard = plan.shards[index - 1];
  if (
    plan.version !== 1 ||
    !shard ||
    shard.index !== index ||
    !Number.isInteger(slot) ||
    slot < 1 ||
    slot > plan.machines ||
    target !== plan.target ||
    trust !== "trusted-project" ||
    typeof beforeLaunch !== "function" ||
    (isolation !== "workspace" && isolation !== "dedicated")
  )
    throw Error("Invalid coordinator assignment.");
  const now = Date.now();
  const delay = plan.deadline - now;
  if (delay <= 0 || plan.createdAt - now > 30000)
    throw Error("Check the clock and the coordinator deadline.");
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(delay)]);
  // A small wall-clock difference must never produce pre-plan evidence.
  if (now < plan.createdAt) await sleep(plan.createdAt - now, undefined, { signal });
  if (Date.now() < plan.createdAt) throw Error("Worker clock moved backwards.");
  const project = await realpath(input.project);
  const artifact = await realpath(input.artifact);
  const directory = join(
    await realpath(dirname(resolve(input.directory))),
    basename(resolve(input.directory)),
  );
  if ([project, artifact].some((path) => directory === path || directory.startsWith(path + sep)))
    throw Error("Keep coordinator output outside pinned inputs.");
  await mkdir(directory, { mode: 0o700 });
  await atomicJson(join(directory, "plan.json"), { plan, digest }, signal);
  const assignment = {
    project,
    artifact,
    plan,
    directory,
    signal,
    index,
    slot,
    trust,
    target,
    digest,
    beforeLaunch,
    isolation,
  };
  const result = await withEnvironment(assignment, (environment) =>
    workFleet({
      project,
      artifact,
      target,
      slot,
      signal,
      trust,
      run: directory,
      host: {
        index,
        digest,
        environment,
        discover: () => discover(assignment, environment),
        beforeLaunch: async () => {
          signal.throwIfAborted();
          if (Date.now() >= plan.deadline) throw Error("Run expired");
          await beforeLaunch();
          signal.throwIfAborted();
          if (Date.now() >= plan.deadline) throw Error("Run expired");
        },
      },
    }),
  );
  if (result.completed !== 1) throw Error("No completed shard in the assigned directory.");
  const dir = part(directory, index);
  const receipt: Receipt = JSON.parse((await readEvidence(join(dir, "result.json"))).toString());
  const report = await readEvidence(evidence(dir), maxReport);
  if (receipt.slot !== slot) throw Error("Wrong worker slot in local evidence.");
  inspect(plan, shard, receipt, report);
  return { receipt, report };
}
