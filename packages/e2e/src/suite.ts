import { createHash } from "node:crypto";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { minimumFreeMiB } from "./fleet-space.js";
import { parseSuite, type Suite } from "@relay/protocol/desktop-suite";
export {
  defaults,
  parseSuite,
  validateSuite,
  checkedWorkload,
  preview,
  type Suite,
} from "@relay/protocol/desktop-suite";

export type Worker = {
  suite: string;
  pool: string;
  project: string;
  artifact: string;
  machines: number;
  slot: number;
};

export async function readSuite(path: string) {
  const file = await lstat(path);
  if (!file.isFile() || file.size > 16384)
    throw Error("Expected a regular suite JSON file up to 16 KiB.");
  return parseSuite(await readFile(path, "utf8"));
}

// The election claims a path in the pool before planning starts. Reject
// overlapping roots up front, including symlinks into an application bundle.
export async function validatePool(pool: string, project: string, artifact: string) {
  const root = await realpath(pool);
  for (const source of [project, artifact]) {
    const path = relative(await realpath(source), root);
    if (path !== ".." && !path.startsWith(".." + sep))
      throw Error("Keep the worker pool outside the project and application.");
  }
}

export function cycleArgs(suite: Suite, host: Worker) {
  return [
    "--pool",
    host.pool,
    "--project",
    host.project,
    "--artifact",
    host.artifact,
    "--target",
    suite.target,
    "--machines",
    String(host.machines),
    "--slot",
    String(host.slot),
    "--period",
    String(suite.periodMinutes),
    "--offset",
    String(suite.offsetMinutes),
    "--batch",
    String(suite.batch),
    "--minimum-tests",
    String(suite.minimumTests),
    ...(suite.selectionDigest ? ["--selection-digest", suite.selectionDigest] : []),
    "--estimate-seconds",
    String(suite.estimateSeconds),
    "--elect",
    "--trust-project",
  ];
}

const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function suiteFingerprint(suite: Suite, host: Worker) {
  return digest([suite, host]);
}

// Check the UTC clock even when launchd delays a tick after sleep or a local time change.
export function utcStart(suite: Pick<Suite, "periodMinutes" | "offsetMinutes">, now: number) {
  const period = suite.periodMinutes * 60000,
    offset = suite.offsetMinutes * 60000;
  return Math.floor((now - offset) / period) * period + offset;
}

export function validTick(start: number, now: number) {
  return now >= start && now - start < 120000;
}

export function windowName(start: number) {
  return new Date(start).toISOString().slice(0, 16).replace(":", "-") + "Z";
}

// The cycle still claims each slot atomically. This avoids logging a second attempt.
export async function due(suite: Suite, host: Worker, now: number) {
  const start = utcStart(suite, now);
  if (!validTick(start, now)) return false;
  try {
    await lstat(join(host.pool, windowName(start) + ".election", "slot-" + host.slot));
    return false;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return true;
    throw error;
  }
}

function xml(value: string) {
  if (/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value))
    throw Error("Choose paths without control characters.");
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export function agent(suite: Suite, host: Worker, root: string, minimumSpace?: string) {
  const minimum = minimumFreeMiB(minimumSpace);
  const label = "dev.relay.suite." + digest([host.pool, host.slot]).slice(0, 20);
  const args = [
    process.execPath,
    "--import",
    "tsx",
    join(root, "scripts", "suite.ts"),
    "tick",
    "--suite",
    host.suite,
    "--pool",
    host.pool,
    "--project",
    host.project,
    "--artifact",
    host.artifact,
    "--machines",
    String(host.machines),
    "--slot",
    String(host.slot),
    "--trust-project",
    "--fingerprint",
    suiteFingerprint(suite, host),
  ];
  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>ProgramArguments</key><array>
${args.map((a) => "    <string>" + xml(a) + "</string>").join("\n")}
  </array>
${
  minimum === undefined
    ? ""
    : `  <key>EnvironmentVariables</key><dict>
    <key>RELAY_FLEET_MIN_FREE_MIB</key><string>${minimum}</string>
  </dict>
`
}  <key>StartInterval</key><integer>60</integer>
</dict></plist>
`;
  return { label, plist };
}
