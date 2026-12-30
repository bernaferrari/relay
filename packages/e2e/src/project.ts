import { resolveE2ELaunch, type E2ELaunchOptions } from "@relay/protocol/e2e-launch";
import { createRequire } from "node:module";
import { pinnedRunnerVersion } from "./runner-version.js";
import { readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { attachProjectMap, readProjectMap, type DeclaredStep } from "./project-map.js";

export async function pinnedE2EProject(
  projectRoot: string,
): Promise<{ root: string; executable: string; version: typeof pinnedRunnerVersion }> {
  const root = await realpath(projectRoot);
  const require = createRequire(join(root, "package.json"));
  const packageRoot = dirname(dirname(require.resolve("e2e")));
  const pkg = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  if (pkg.name !== "e2e" || pkg.version !== pinnedRunnerVersion)
    throw new Error(`This integration requires the project's installed e2e@${pinnedRunnerVersion}`);
  return { root, executable: resolve(packageRoot, pkg.bin.e2e), version: pinnedRunnerVersion };
}

export type DiscoveredE2ETest = {
  id: string;
  file: string;
  title: string;
  titlePath: string[];
  kind?: string;
  target: string;
  agent: string;
  disposition: "run" | "skip";
  source?: { file: string; line: number; column: number };
  mapSteps?: DeclaredStep[];
  captureSteps?: true;
  background?: true;
  desktopTrace?: true;
};

// Per-launch options are never inherited by the next run, a
// different project, or inventory collection from the service's parent shell.
export function projectEnvironment(
  source: NodeJS.ProcessEnv,
  options: E2ELaunchOptions = {},
): NodeJS.ProcessEnv {
  const { captureSteps, background } = resolveE2ELaunch(options);
  const env: NodeJS.ProcessEnv = { ...source, E2E_TELEMETRY_DISABLED: "1" };
  delete env.RELAY_E2E_TRACE;
  delete env.RELAY_E2E_SWIFT_LEASE;
  if (captureSteps === true) env.RELAY_E2E_CAPTURE_STEPS = "1";
  else delete env.RELAY_E2E_CAPTURE_STEPS;
  if (background === true) env.RELAY_E2E_BACKGROUND = "1";
  else delete env.RELAY_E2E_BACKGROUND;
  return env;
}

// Allow long generated case names and paths (the runner repeats each in its
// source, title, and identity). Still bound collection before JSON parsing.
const maxInventoryBytes = 8 * 1024 * 1024;

/** Upstream collects its own code. Call only after explicit project trust. */
export async function discoverE2EProject(
  projectRoot: string,
  configFile: string,
  signal: AbortSignal,
  selection?: readonly ["--grep", string, "--target", string, "--", string],
  options: E2ELaunchOptions = {},
) {
  const { captureSteps, background } = resolveE2ELaunch(options);
  const { root, executable } = await pinnedE2EProject(projectRoot);
  signal.throwIfAborted();
  const map = await readProjectMap(root);
  if (captureSteps && !map?.captureSteps)
    throw Error("This project no longer supports step screenshots. Refresh tests.");
  // Discovery checks for any opt-in. The complete current inventory then
  // determines whether every selected test supports this particular launch.
  if (background && (!map || ![...map.journeys.values()].some((path) => path.background)))
    throw Error("This project no longer supports background runs. Refresh tests.");
  signal.throwIfAborted();
  const output = await new Promise<string>((done, reject) => {
    const child = spawn(
      process.execPath,
      [executable, "list", "--config", configFile, "--reporter", "json", ...(selection ?? [])],
      {
        cwd: root,
        stdio: ["ignore", "pipe", "pipe"],
        env: projectEnvironment(process.env, options),
      },
    );
    const chunks: Buffer[] = [];
    let bytes = 0;
    let stderr = "";
    let escalation: ReturnType<typeof setTimeout> | undefined;
    const abort = () => {
      child.kill("SIGINT");
      escalation ??= setTimeout(() => child.kill("SIGKILL"), 3000);
      escalation.unref();
    };
    signal.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk) => {
      bytes += chunk.length;
      if (bytes > maxInventoryBytes) abort();
      else chunks.push(chunk);
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + String(chunk)).slice(-8192);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(escalation);
      signal.removeEventListener("abort", abort);
      if (signal.aborted) reject(signal.reason);
      else if (bytes > maxInventoryBytes)
        reject(new Error("Project discovery output exceeds its limit"));
      else if (code !== 0) reject(new Error(stderr || "e2e could not discover Tests"));
      else done(Buffer.concat(chunks).toString("utf8"));
    });
  });
  const parsed = JSON.parse(output);
  if (!Array.isArray(parsed.pairs) || parsed.pairs.length > 10_000)
    throw new Error("Invalid upstream Test inventory");
  const ids = new Set<string>();
  for (const pair of parsed.pairs) {
    if (
      !pair ||
      ["id", "file", "title", "target", "agent"].some(
        (key) => typeof pair[key] !== "string" || !pair[key],
      ) ||
      !Array.isArray(pair.titlePath) ||
      !pair.titlePath.length ||
      pair.titlePath.some((part: unknown) => typeof part !== "string") ||
      !["run", "skip"].includes(pair.disposition) ||
      ids.has(pair.id)
    )
      throw new Error("Invalid upstream Test inventory");
    ids.add(pair.id);
  }
  // A filtered CLI selection cannot establish uniqueness across the project.
  return attachProjectMap(parsed.pairs, selection ? undefined : map);
}
