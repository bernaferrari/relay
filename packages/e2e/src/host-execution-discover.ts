// This entry is forked with the same allowlisted environment as the runner.
// Project discovery loads executable configuration. Keep that code out of
// the worker process holding the coordinator authentication and permit.
import { fingerprint, projectInventory, selected } from "./fleet-plan.js";

async function discover() {
  const [project, target, artifact, index, total] = process.argv.slice(2);
  const inventory = await projectInventory(project, target, artifact);
  const inventoryDigest = fingerprint(await inventory());
  const idsDigest = fingerprint(selected(await inventory(Number(index), Number(total)), target));
  process.send!({ inventoryDigest, idsDigest });
}

if (process.send)
  discover().catch(() => {
    process.exitCode = 1;
  });
