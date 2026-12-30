import { realpath, mkdir, lstat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep, isAbsolute } from "node:path";
import type { Report } from "e2e";
import type { Artifact } from "./artifacts.js";
import { inspect, part, readEvidence, readPlan, evidence, type Receipt } from "./fleet-report.js";
import { fingerprint, sha } from "./fleet-plan.js";
import { ensureHost, maxReport } from "./host-model.js";
import { approveScreenshots, maxScreenshots, maxScreenshotBytes } from "./host-media-sync.js";
import { mediaType, artifacts } from "./host-inspection.js";

async function privateDestination(path: string, project: string, run: string) {
  const requested = resolve(path);
  const destination = join(await realpath(dirname(requested)), basename(requested));
  ensureHost(
    [project, run].every((dir) => destination !== dir && !destination.startsWith(dir + sep)),
    "Keep published evidence outside the project and receipts.",
  );
  await mkdir(destination, { recursive: true, mode: 0o700 });
  const owner = await lstat(destination);
  ensureHost(
    owner.isDirectory() &&
      !(owner.mode & 0o077) &&
      (!process.getuid || owner.uid === process.getuid()) &&
      (await realpath(destination)) === destination,
    "Use a private destination outside the project.",
  );
  return destination;
}

export async function publishMedia(input: {
  project: string;
  run: string;
  index: number;
  destination: string;
  logs: boolean;
  stageScreenshots?: boolean;
}) {
  ensureHost(!(input.logs && input.stageScreenshots));
  const project = await realpath(input.project),
    run = await realpath(input.run);
  const plan = await readPlan(run);
  const shard = plan.shards[input.index - 1];
  ensureHost(shard && shard.index === input.index);
  const dir = part(run, shard.index);
  ensureHost((await lstat(dir)).isDirectory());
  const receipt = JSON.parse((await readEvidence(join(dir, "result.json"))).toString()) as Receipt;
  const report = await readEvidence(evidence(dir), maxReport);
  const rows: Report["run"]["results"][number][] = [];
  inspect(plan, shard, receipt, report, { capture: (selected) => rows.push(...selected) });
  // inspect validates the worker's output directory. E2E report-1 paths
  // are relative to its results tree, separate from reports and sessions.
  const root = join(project, receipt.artifactDirectory, "results");
  const destination = await privateDestination(input.destination, project, run);
  const prefix = fingerprint(plan) + "-" + receipt.sha256 + "-";
  const items = new Map<string, Artifact>();
  let skipped = 0,
    bytes = 0;
  for (const row of rows)
    if (row.kind === "test")
      artifacts(row, (file) => {
        const type = mediaType(file);
        if (
          !type ||
          (input.stageScreenshots && file.kind !== "screenshot") ||
          !file.path ||
          !file.sha256 ||
          (type === "text/plain" && !input.logs)
        ) {
          skipped++;
          return;
        }
        items.set(file.sha256, file);
      });
  if (input.stageScreenshots) ensureHost(items.size <= maxScreenshots);
  let published = 0;
  for (const [hash, file] of items) {
    const name = file.path!;
    ensureHost(!isAbsolute(name) && !name.split(/[\\/]/).includes(".."), "Unsafe capture path.");
    const path = resolve(root, name);
    ensureHost(
      path.startsWith(root + sep) &&
        (await realpath(path)) === path &&
        (await lstat(path)).nlink === 1,
      "Unsafe capture path.",
    );
    const max = file.kind === "log" ? 262144 : file.kind === "video" ? 67108864 : 8388608;
    const data = await readEvidence(path, max);
    ensureHost(
      data.length > 0 &&
        (file.size === undefined || file.size === data.length) &&
        sha(data) === hash &&
        bytes + data.length <= (input.stageScreenshots ? maxScreenshotBytes : 512 * 1024 * 1024),
      "Check capture size and digest.",
    );
    const dest = join(destination, prefix + hash);
    try {
      await writeFile(dest, data, { flag: "wx", mode: 0o600 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      const existing = await lstat(dest);
      ensureHost(
        existing.isFile() &&
          existing.nlink === 1 &&
          !(existing.mode & 0o077) &&
          (!process.getuid || existing.uid === process.getuid()) &&
          sha(await readEvidence(dest, max)) === hash,
        "An existing publication is unsafe or has changed.",
      );
    }
    bytes += data.length;
    published++;
  }
  if (input.stageScreenshots && published) {
    await approveScreenshots(destination, {
      version: 1,
      plan: fingerprint(plan),
      report: receipt.sha256,
      images: [...items.keys()],
    });
    return { staged: published, skipped, bytes };
  }
  return input.stageScreenshots ? { staged: 0, skipped, bytes } : { published, skipped, bytes };
}
