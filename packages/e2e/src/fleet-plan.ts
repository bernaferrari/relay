import { createHash } from "node:crypto";
import { createReadStream, readFileSync, lstatSync } from "node:fs";
import { readdir, readlink, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { desktopCaseHash, desktopSelectionDigest } from "@relay/protocol/desktop-suite";
import type { ListedPair, ListOptions, ListResult } from "e2e/runner";
import { pinnedE2EProject } from "./project.js";
import { pinnedRunnerVersion } from "./runner-version.js";

// Reserve a separate E2E target so synthetic runs cannot share timing
// history or baseline comparisons with real desktop workloads.
export const rehearsalTarget = "relay-offline-rehearsal";

export type Shard = { index: number; ids: string[]; estimateMs: number };
export type FleetPartition = { machines: number; shards: Shard[] };
// A distinct format prevents old, shared-directory-only workers from taking
// every shard on their own local copy of a portable plan.
export type FleetPlan = FleetPartition &
  (
    | { version: 1 }
    | { version: 2; transport: "artifacts"; cycleId: string; assignment: number[] }
  ) & {
    runner: string;
    target: string;
    projectDigest: string;
    artifactDigest: string;
    inventoryDigest: string;
    /** Coordinator-only subset of a verified failed run, retaining its inventory pin. */
    failureSource?: string;
    timing?: { reserveMs: number; learnedTests: number };
    createdAt: number;
    deadline: number;
  };
export type Selection = Pick<
  ListedPair,
  "id" | "kind" | "target" | "disposition" | "serialId" | "agent"
>;
export type Inventory = (index?: number, total?: number) => Promise<readonly Selection[]>;
export const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
export const fingerprint = (data: unknown) => sha(JSON.stringify(data));

/** Stable across collection order, new builds and changes in the worker pool.
 * Hash every ID the same way as JUnit, even a 64-character ID. */
export function identifySelection(target: string, ids: readonly string[]) {
  const caseHashes = ids.map(desktopCaseHash).sort();
  return {
    version: 1,
    target,
    caseHashes,
    selectionDigest: desktopSelectionDigest(target, caseHashes),
  };
}

/** Match content across checkouts even when their absolute paths differ. */
export async function treeDigest(
  path: string,
  project = false,
  substitute?: { name: string; bytes: Buffer },
) {
  const root = await realpath(path);
  const hash = createHash("sha256");
  const ignored = new Set([".git", "node_modules", ".relay", ".e2e", ".DS_Store"]);
  // Batch small bundle entries without paying a thread-pool round trip per
  // stat/open/read/close. Yield regularly for cancellation and worker leases.
  let entries = 0;
  async function visit(name: string) {
    if (++entries % 64 === 0) await new Promise<void>((done) => setImmediate(done));
    const file = join(root, name);
    const info = lstatSync(file);
    if (info.isDirectory()) {
      hash.update(JSON.stringify(["directory", name]));
      for (const item of (await readdir(file)).sort()) {
        if (!project || !ignored.has(item)) await visit(join(name, item));
      }
    } else if (info.isSymbolicLink()) {
      if (!(await realpath(file)).startsWith(root + sep))
        throw new Error("The pinned tree contains an external link");
      hash.update(JSON.stringify(["link", name, await readlink(file)]));
    } else if (info.isFile()) {
      const replacement = substitute?.name === name ? substitute.bytes : undefined;
      hash.update(
        JSON.stringify(["file", name, replacement?.length ?? info.size, info.mode & 0o111]),
      );
      if (replacement) hash.update(replacement);
      else if (info.size <= 65536) hash.update(readFileSync(file));
      else
        for await (const chunk of createReadStream(file, { highWaterMark: 1024 * 1024 }))
          hash.update(chunk);
    } else throw new Error("Pin only regular files and directories");
  }
  await visit("");
  return hash.digest("hex");
}

/** Resolve the project's pinned public API. Upstream owns serial grouping and setup selection. */
export async function projectInventory(project: string, target: string, artifact: string) {
  const { root } = await pinnedE2EProject(project);
  const specifier = createRequire(join(root, "package.json")).resolve("e2e/runner");
  const { list }: { list: (options: ListOptions) => Promise<ListResult> } = await import(
    pathToFileURL(specifier).href
  );
  return async (index?: number, total?: number, grep?: RegExp) => {
    const { pairs, targets } = await list({
      cwd: root,
      targets: [target],
      ...(grep && { grep: [grep] }),
      env: { ...process.env, CI: "1", E2E_TELEMETRY_DISABLED: "1", RELAY_FLEET_ARTIFACT: artifact },
      ...(index && total ? { shard: { index, total } } : {}),
    });
    if (targets.length !== 1 || targets[0] !== target)
      throw new Error("Expected exactly one target");
    return pairs.filter((p) => p.target === target && p.disposition !== "filtered");
  };
}

export function selected(pairs: readonly Selection[], target: string) {
  const ids = pairs.filter((p) => p.kind === "test").map((p) => p.id);
  if (
    !ids.length ||
    ids.length > 10000 ||
    new Set(ids).size !== ids.length ||
    pairs.some((p) => p.target !== target || p.disposition !== "run" || !p.id)
  )
    throw new Error("Expected 1–10,000 unique tests on the chosen target with no skips");
  return ids;
}

export async function planShards(
  inventory: Inventory,
  options: {
    target: string;
    machines: number;
    batch: number;
    minimumTests?: number;
    selectionDigest?: string;
    estimateMs: number;
    history?: Map<string, number>;
    profile?: { byHash: Map<string, number>; overheadMs: number };
  },
) {
  const pairs = await inventory();
  const ids = selected(pairs, options.target);
  if (ids.length < (options.minimumTests ?? 1))
    throw Error(
      "Selected " +
        ids.length +
        " tests, below the required minimum of " +
        options.minimumTests +
        ". Check discovery and the selected target before starting.",
    );
  if (
    options.selectionDigest !== undefined &&
    identifySelection(options.target, ids).selectionDigest !== options.selectionDigest
  )
    throw Error(
      "The selected tests differ from the reviewed selection. No assignments were published.",
    );
  const pending = new Set(ids);
  const groups = new Set(
    pairs
      .filter((p) => p.kind === "test")
      .map((p) => (p.serialId ? JSON.stringify([p.agent, p.serialId]) : p.id)),
  );
  const total = Math.min(
    128,
    groups.size,
    options.machines * Math.ceil(ids.length / options.batch / options.machines),
  );
  const shards: Shard[] = [];
  for (let index = 1; index <= total; index++) {
    const shardIds = selected(await inventory(index, total), options.target);
    let estimateMs = options.profile?.overheadMs ?? 0;
    for (const id of shardIds) {
      if (!pending.delete(id)) throw new Error("Overlapping or unknown shard tests");
      estimateMs +=
        options.history?.get(id) ??
        options.profile?.byHash.get(fingerprint(id)) ??
        options.estimateMs;
    }
    shards.push({ index, ids: shardIds, estimateMs });
  }
  if (pending.size) throw new Error("Incomplete E2E shard selection");
  return { inventoryDigest: fingerprint(pairs), shards };
}

export const priority = (plan: FleetPartition) =>
  [...plan.shards].sort((a, b) => b.estimateMs - a.estimateMs || a.index - b.index);

export function distribute(plan: FleetPartition) {
  const loads = Array<number>(plan.machines).fill(0);
  const caseCounts = Array<number>(plan.machines).fill(0);
  const assignment: number[] = [];
  let tests = 0;
  for (const shard of priority(plan)) {
    const index = loads.indexOf(Math.min(...loads));
    assignment[shard.index - 1] = index + 1;
    loads[index] += shard.estimateMs;
    caseCounts[index] += shard.ids.length;
    tests += shard.ids.length;
  }
  return { assignment, loads, caseCounts, tests };
}

export function forecast(plan: FleetPlan) {
  const { loads, caseCounts, tests } = distribute(plan);
  const reserveMs = plan.timing?.reserveMs ?? 0;
  const windowMs = plan.deadline - plan.createdAt - reserveMs;
  const longestMs = Math.max(...loads);
  return {
    tests,
    machines: plan.machines,
    shards: plan.shards.length,
    estimatedMinutes: Math.ceil((longestMs + reserveMs) / 60000),
    headroomSeconds: Math.floor((windowMs - longestMs) / 1000),
    // A worker cannot divide a shard between Macs. Use the busiest assigned
    // session even when the number of slots exceeds the number of tests.
    secondsPerTestAtCapacity:
      Math.floor(Math.max(0, windowMs) / Math.max(...caseCounts) / 100) / 10,
    fits: longestMs <= windowMs,
  };
}

export const runnerVersion = pinnedRunnerVersion;
