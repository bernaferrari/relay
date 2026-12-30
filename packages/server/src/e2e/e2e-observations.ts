import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, realpath, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  desktopObservationSchema,
  type DesktopObservation,
  type E2EExecution,
} from "@relay/protocol";
import type { FinishedRun } from "@relay/e2e";

type Finding = NonNullable<E2EExecution["results"]>[number]["finding"];
// Classify observable failure signals. Never send the raw error, locator or typed input.
export function finding(message: string | undefined, outcome: string | undefined): Finding {
  const text = message?.slice(0, 1024).split("\n", 1)[0] ?? "";
  if (/background|headless|foreground|steal focus|covered window/i.test(text)) return "background";
  if (
    /unlock this mac|inactive session|permission|accessibility access|not authorized|not trusted|agent-desktop.*not (found|installed)|sign.in required|ECONNREFUSED|ENOSPC|EACCES/i.test(
      text,
    )
  )
    return "environment";
  if (
    /dirty|unsaved|open dialog|expected.*window|wrong window|draft is not empty|changed window|no active window|no matching process|not running/i.test(
      text,
    )
  )
    return "precondition";
  if (
    /locator|ambiguous|stale (?:element|control)|element.*(?:detached|missing)|multiple (?:match|element)|action timed out|driver|automation/i.test(
      text,
    )
  )
    return "automation";
  if (/^expect\.|assertion failed/i.test(text) || outcome === "product-failure") return "assertion";
  if (outcome === "harness-failure") return "environment";
  return "unknown";
}

export type ObservationIndex = Record<
  string,
  { observation: DesktopObservation; videoHash?: string }
>;
const recordingIssues = new Set([
  "Window recording requires macOS 14.2 and Screen Recording access.",
  "The window was protected or unavailable for recording.",
  "Another window covered the test window.",
  "The test window moved or lost focus.",
  "A control was protected or could not be verified.",
  "The recording exceeded five minutes.",
  "No focused test window was observed.",
  "No verified video frames were available.",
  "ScreenCaptureKit could not start the window recording.",
  "The video encoder stopped.",
]);
const maximumMovie = 64 * 1024 * 1024;
const hash = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
async function bounded(path: string, limit: number, root: string) {
  const canonical = await realpath(path);
  if (canonical !== path || !canonical.startsWith(root + "/")) throw Error("Invalid trace path");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size, nlink } = await file.stat();
    if (nlink !== 1 || size <= 0 || size > limit || !(await file.stat()).isFile())
      throw Error("Invalid trace size");
    const data = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== size) throw Error("Trace changed during read");
    return data.subarray(0, size);
  } finally {
    await file.close();
  }
}

// Sidecars belong only to the final attempt of a selected, independent result.
// The runner's output directory uses the first sixteen hex digits of the result ID.
export async function retainObservations(
  output: string,
  storage: string,
  report: FinishedRun["report"],
  recording: boolean,
): Promise<ObservationIndex> {
  const index: ObservationIndex = {};
  const root = await realpath(output).catch(() => undefined);
  if (!root) return index;
  const results = join(root, "results");
  if ((await realpath(results).catch(() => undefined)) !== results) return index;
  const dirs = new Map<string, string | null>();
  for (const entry of await readdir(results, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const prefix = /-([a-f0-9]{16})$/.exec(entry.name)?.[1];
    if (prefix) dirs.set(prefix, dirs.has(prefix) ? null : entry.name);
  }
  let videoBytes = 0,
    budget = 4 * 1024 * 1024;
  const prefixes = new Set<string>();
  const duplicates = new Set<string>();
  for (const r of report.run.results) {
    const prefix = r.id.slice(0, 16);
    if (prefixes.has(prefix)) duplicates.add(prefix);
    prefixes.add(prefix);
  }
  for (const result of report.run.results) {
    const last = result.attempts.at(-1);
    if (!result.selected || result.serialGroupId || !last || !/^[0-9a-f]{64}$/.test(result.id))
      continue;
    const prefix = result.id.slice(0, 16);
    const dir = dirs.get(prefix);
    if (!dir || duplicates.has(prefix) || !Number.isSafeInteger(last.index) || last.index < 0)
      continue;
    const attempt = join(results, dir, "attempt-" + (last.index + 1));
    try {
      const raw = await bounded(
        join(attempt, "desktop-trace.json"),
        Math.min(512 * 1024, budget),
        root,
      );
      const t = desktopObservationSchema.parse(JSON.parse(raw.toString("utf8")));
      const start = Date.parse(last.startedAt);
      const end = start + (last.durationMs ?? 0);
      if (
        !Number.isFinite(start) ||
        t.startedAt < start - 1000 ||
        t.endedAt > end + 1000 ||
        t.endedAt < t.startedAt ||
        (t.mode === "trace" && !recording) ||
        (t.mode === "metadata" && (t.states.length > 1 || t.samples.length || t.video))
      )
        continue;
      if (
        [t.states, t.samples].some((list) =>
          list.some(
            (v, i) => v.at < t.startedAt || v.at > t.endedAt || (i > 0 && v.at < list[i - 1]!.at),
          ),
        )
      )
        continue;
      budget -= raw.length;
      // The local report is project-controlled. Surface known, fixed
      // messages only. Arbitrary diagnostics can contain window contents.
      if (t.issue && !recordingIssues.has(t.issue)) t.issue = "Some diagnostics are unavailable.";
      const retained: ObservationIndex[string] = { observation: t };
      if (t.video) {
        try {
          if (
            t.video.startedAt < t.startedAt ||
            t.video.endedAt > t.endedAt ||
            t.video.endedAt <= t.video.startedAt
          )
            throw Error("Invalid video time");
          const bytes = await bounded(
            join(attempt, "desktop-window.mp4"),
            Math.min(maximumMovie, 192 * 1024 * 1024 - videoBytes),
            root,
          );
          if (bytes.toString("ascii", 4, 8) !== "ftyp") throw Error("Unsupported movie");
          await mkdir(storage, { recursive: true, mode: 0o700 });
          const digest = hash(bytes);
          await writeFile(join(storage, digest + ".mp4"), bytes, { flag: "wx", mode: 0o600 }).catch(
            (e) => {
              if (e.code !== "EEXIST") throw e;
            },
          );
          retained.videoHash = digest;
          videoBytes += bytes.length;
        } catch {
          delete t.video;
          t.issue = "Video unavailable. Check recording permission and file size.";
        }
      }
      index[result.id] = retained;
    } catch {
      /* Missing or invalid diagnostics never substitute for a result. */
    }
  }
  return index;
}
export async function readMovie(storage: string, digest: string) {
  if (!/^[a-f0-9]{64}$/.test(digest)) throw Error("Unknown video");
  const root = await realpath(storage);
  const bytes = await bounded(join(root, digest + ".mp4"), maximumMovie, root);
  if (hash(bytes) !== digest) throw Error("Video no longer matches the retained run");
  return bytes;
}
