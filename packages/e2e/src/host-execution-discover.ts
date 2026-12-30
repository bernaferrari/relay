// This entry is forked with the same allowlisted environment as the runner.
// Project discovery loads executable configuration. Keep that code out of
// the worker process holding the coordinator authentication and permit.
import { fingerprint, projectInventory, selected } from "./fleet-plan.js";
import { readPlan } from "./fleet-report.js";

async function discover() {
  const [project, target, artifact, index, directory] = process.argv.slice(2);
  const plan = await readPlan(directory);
  const inventory = await projectInventory(project, target, artifact);
  const all = await inventory();
  const inventoryDigest = fingerprint(all);
  if (!plan.failureSource) {
    const batch = await inventory(Number(index), plan.shards.length);
    process.send!({ inventoryDigest, idsDigest: fingerprint(selected(batch, target)) });
    return;
  }
  // The pinned runner selects by title, not case ID. Derive literal titles
  // locally and have upstream resolve the exact CLI filter (including serial
  // closure and setups). The worker compares ordered IDs before requesting a
  // launch, so a title collision or a partial serial group fails closed.
  const ids = new Set(plan.shards[Number(index) - 1]!.ids);
  const titles = all
    .filter((p) => p.kind === "test" && ids.has(p.id))
    .map((p) => p.titlePath.join(" ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!titles.length || titles.length !== ids.size) throw Error("Missing tests.");
  const grep = new RegExp("^(?:" + titles.join("|") + ")$");
  const batch = await inventory(1, 1, grep);
  process.send!({
    inventoryDigest,
    idsDigest: fingerprint(selected(batch, target)),
    grep: grep.source,
  });
}

if (process.send)
  discover().catch(() => {
    process.exitCode = 1;
  });
