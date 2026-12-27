import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fingerprint } from "./fleet-plan.js";
import { inspectPart, part, readEvidence, readPlan } from "./fleet-report.js";
import { atomicJson } from "./import-run.js";

// Job archives are extracted by the site's CI. Never recursively import an
// archive, follow links, execute code, or take paths from an evidence file.
async function directory(path: string) {
  if (!(await lstat(path)).isDirectory()) throw Error("Expected a regular results directory");
}

async function portablePlan(root: string) {
  await directory(root);
  const plan = await readPlan(root);
  if (plan.version !== 2) throw Error("Collect requires an original portable plan");
  return { plan, digest: fingerprint(plan) };
}

export async function collectFleet(options: { plan: string; run: string; from: string[] }) {
  const { plan, digest } = await portablePlan(options.plan);
  const assigned = new Set<number>();
  const sources = new Map<number, string>();
  if (options.from.length > plan.machines) throw Error("More job directories than planned slots");
  for (const path of options.from) {
    const returned = await portablePlan(path);
    const assignment = JSON.parse(
      (await readEvidence(join(path, "assignment.json"), 4096)).toString(),
    );
    const slot = assignment.slot;
    if (
      returned.digest !== digest ||
      assignment.planDigest !== digest ||
      !plan.assignment.includes(slot)
    )
      throw Error("Job output belongs to a different plan or slot");
    if (assigned.has(slot)) throw Error("Duplicate portable worker slot");
    assigned.add(slot);
    for (const name of await readdir(path)) {
      if (name.startsWith("slot-"))
        throw Error("Wait for workers to finish before collecting their results");
      if (!name.startsWith("shard-")) continue;
      const index = Number(name.slice(6));
      if (
        !Number.isSafeInteger(index) ||
        name !== "shard-" + index ||
        plan.assignment[index - 1] !== slot ||
        sources.has(index)
      )
        throw Error("Duplicate or misassigned shard in worker output");
      const dir = part(path, index);
      await directory(dir);
      sources.set(index, dir);
    }
  }
  // Use a new private destination. Publish the plan last so a partial import
  // can never be interpreted as a complete run by another process.
  await mkdir(options.run, { mode: 0o700 });
  const ids = new Set<string>();
  for (const shard of plan.shards) {
    const source = sources.get(shard.index);
    if (!source) continue; // Missing assignments stay pending and block the gate.
    const dest = part(options.run, shard.index);
    await mkdir(dest, { mode: 0o700 });
    const files = await readdir(source);
    for (const name of ["owner.json", "report.json", "result.json"]) {
      if (!files.includes(name)) continue;
      const bytes = await readEvidence(
        join(source, name),
        name === "report.json" ? 128 * 1024 * 1024 : 16384,
      );
      await writeFile(join(dest, name), bytes, { flag: "wx", mode: 0o600 });
    }
    const record = await inspectPart(dest, plan, shard);
    if (
      record.status === "invalid" ||
      ("slot" in record &&
        record.slot !== undefined &&
        record.slot !== plan.assignment[shard.index - 1])
    )
      throw Error("Rejected invalid evidence for shard " + shard.index);
    if ("runId" in record) {
      if (ids.has(record.runId)) throw Error("A run ID appears in multiple shards");
      ids.add(record.runId);
    }
  }
  await atomicJson(join(options.run, "plan.json"), { plan, digest: fingerprint(plan) });
}
