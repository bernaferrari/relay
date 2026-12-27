import { lstat, mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

type Window = {
  start: number;
  deadline: number;
  machines: number;
  target: string;
  batch: number;
  minimumTests: number;
  selectionDigest?: string;
  estimateSeconds: number;
  elect: boolean;
};

// A directory rename can only win once because the destination is nonempty.
// Publishing the next ordinal, rather than a path keyed by start time, makes
// conflicting offsets contend for the same reservation. An interrupted writer
// can leave a temporary directory but never a lock that prevents future runs.
export async function reserveWindow(pool: string, window: Window) {
  const records = join(pool, ".relay-windows");
  try {
    await mkdir(records, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST" || !(await lstat(records)).isDirectory())
      throw error;
  }
  for (let attempt = 0; attempt < 4; attempt++) {
    const latest = (await readdir(records)).reduce(
      (highest, name) => (/^[1-9]\d*$/.test(name) ? Math.max(highest, Number(name)) : highest),
      0,
    );
    if (latest) {
      const file = join(records, String(latest), "settings.json");
      const stored = JSON.parse(await readFile(file, "utf8"));
      if (
        !Number.isSafeInteger(stored.start) ||
        !Number.isSafeInteger(stored.deadline) ||
        stored.deadline <= stored.start ||
        !Number.isSafeInteger(latest)
      ) {
        throw Error("Invalid scheduled window record. Inspect the pool before continuing.");
      }
      if (window.start === stored.start) {
        const matches = Object.entries(window).every(([key, value]) => stored[key] === value);
        if (!matches || stored.selectionDigest !== window.selectionDigest)
          throw Error("Worker settings disagree with the current scheduled window.");
        return;
      }
      if (window.start < stored.deadline)
        throw Error(
          "The new schedule overlaps a reserved window. Wait for the next full UTC window.",
        );
    }
    const stage = await mkdtemp(join(records, ".opening-"));
    try {
      await writeFile(join(stage, "settings.json"), JSON.stringify(window), {
        flag: "wx",
        mode: 0o600,
      });
      await rename(stage, join(records, String(latest + 1)));
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "EEXIST" && code !== "ENOTEMPTY") throw error;
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
  }
  throw Error("Could not confirm the active window. Check the shared filesystem.");
}
