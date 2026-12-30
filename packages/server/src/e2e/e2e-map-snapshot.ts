import type { Launch } from "./e2e-launch.js";
import { createHash } from "node:crypto";
import { lstat, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { atomicJson, discoverE2EProject } from "@relay/e2e";
import type { E2EProject } from "@relay/protocol";

type Steps = NonNullable<E2EProject["tests"][number]["mapSteps"]>;
type Snapshot = {
  routes: Steps;
  cases: [string, number[]][];
};

function digest(snapshot: Snapshot) {
  return createHash("sha256").update(JSON.stringify(snapshot)).digest("hex");
}

// These switches are inherited by every test in the upstream worker.
// Validate both the imported inventory and the exact current selection.
type Candidate = Pick<
  E2EProject["tests"][number],
  "id" | "disposition" | "captureSteps" | "background" | "desktopTrace"
> & {
  kind?: unknown;
};
export function requireLaunchSupport(
  tests: readonly Candidate[],
  selectedId?: string,
  launch: Launch = {},
) {
  const { captureSteps, background, desktopTrace } = launch;
  if (!captureSteps && !background && !desktopTrace) return;
  const selected = tests.filter(
    (test) =>
      test.disposition === "run" &&
      test.kind !== "setup" &&
      (!selectedId || selectedId === test.id),
  );
  if (desktopTrace && (!selected.length || selected.some((test) => test.desktopTrace !== true)))
    throw Error("Every selected test must allow foreground diagnostic recording. Refresh tests.");
  if (captureSteps && (!selected.length || selected.some((test) => test.captureSteps !== true)))
    throw Error(
      "Every selected test must support step screenshots. Refresh tests or choose a supported test.",
    );
  if (background && (!selected.length || selected.some((test) => test.background !== true)))
    throw Error(
      "Every selected test must support background runs. Refresh tests or choose a supported test.",
    );
}

/** Only the digest goes in the execution index. Duplicate routes and repeated
 * runs of the same plan share storage, including across retries and restarts. */
export async function captureMapSnapshot(
  root: string,
  projectRoot: string,
  config: string,
  selectedId?: string,
  launch: Launch = {},
): Promise<{ digest: string | null; backgroundJourneys?: string[] }> {
  const { captureSteps, background, desktopTrace } = launch;
  const file = await lstat(join(projectRoot, "relay.map.json")).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  });
  if (!file) {
    if (desktopTrace) throw Error("This project no longer supports desktop recording.");
    if (captureSteps)
      throw Error("This project no longer supports step screenshots. Refresh tests.");
    if (background) throw Error("This project no longer supports background runs. Refresh tests.");
    return { digest: null };
  }

  // A project can change since Open, and a filtered discovery can't detect a
  // second declaration with the same title. Bind against the full inventory.
  const tests = await discoverE2EProject(
    projectRoot,
    config,
    AbortSignal.timeout(30_000),
    undefined,
    captureSteps,
    background,
  );
  requireLaunchSupport(tests, selectedId, launch);
  const snapshot: Snapshot = { routes: [], cases: [] };
  const indices = new Map<string, number>();
  const backgroundJourneys = background ? ([] as string[]) : undefined;
  for (const test of tests) {
    if (selectedId && test.id !== selectedId) continue;
    if (test.disposition === "run" && test.kind !== "setup") backgroundJourneys?.push(test.title);
    const path = (test.mapSteps ?? []).map((step) => {
      let index = indices.get(step.key);
      if (index === undefined) {
        index = snapshot.routes.push(step) - 1;
        indices.set(step.key, index);
      }
      return index;
    });
    snapshot.cases.push([test.id, path]);
  }
  const hash = digest(snapshot);
  const directory = join(root, "maps");
  await mkdir(directory, { recursive: true });
  await atomicJson(join(directory, hash + ".json"), snapshot);
  return { digest: hash, backgroundJourneys };
}

export async function readMapSnapshot(
  root: string,
  hash?: string | null,
): Promise<Map<string, Steps> | null | undefined> {
  if (hash === null) return null;
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return undefined;
  try {
    const path = join(root, "maps", hash + ".json");
    const file = await lstat(path);
    if (!file.isFile() || file.size > 16 * 1024 * 1024) return undefined;
    const snapshot: Snapshot = JSON.parse(await readFile(path, "utf8"));
    if (digest(snapshot) !== hash) return undefined;
    return new Map(
      snapshot.cases.map(([id, path]) => [id, path.map((index) => snapshot.routes[index]!)]),
    );
  } catch {
    // Missing or corrupt ancillary data must not hide the recorded action path.
    return undefined;
  }
}
