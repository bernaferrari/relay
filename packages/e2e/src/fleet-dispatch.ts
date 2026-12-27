import { lstat } from "node:fs/promises";
import { join } from "node:path";
import { readEvidence } from "./fleet-report.js";
import { windowName } from "./suite.js";

type Dispatch = { failed: true } | { digest: string };

/** Missing decisions may still be in progress. Reject malformed decisions
 * and links rather than silently treating them as absent or approved. */
export async function readDispatch(pool: string, start: number): Promise<Dispatch | undefined> {
  const election = join(pool, windowName(start) + ".election");
  const planner = join(election, "planner");
  try {
    for (const dir of [election, planner]) {
      if (!(await lstat(dir)).isDirectory()) throw Error("Invalid election directory.");
    }
    const data = await readEvidence(join(planner, "dispatch.json"));
    const decision = JSON.parse(data.toString());
    if (decision && Object.keys(decision).length === 1) {
      if (decision.failed === true) return { failed: true };
      if (typeof decision.digest === "string" && /^[a-f0-9]{64}$/.test(decision.digest))
        return { digest: decision.digest };
    }
    throw Error("Invalid dispatch decision.");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw Error("Unable to verify the coordinator decision.");
  }
}
