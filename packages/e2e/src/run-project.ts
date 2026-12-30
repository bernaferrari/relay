import { resolveE2ELaunch, type E2ELaunchOptions } from "@relay/protocol/e2e-launch";
import { spawn } from "node:child_process";
import { watchProcessGroup } from "./host-execution-group.js";
import { pinnedE2EProject, projectEnvironment } from "./project.js";
import { readProjectMap } from "./project-map.js";

/** Explicit trust is required before loading the project's executable configuration. */
export async function runE2EProject(
  options: E2ELaunchOptions & {
    projectRoot: string;
    fleetArtifact?: string;
    trust: "trusted-project";
    /** Internal compiler output. Never accept from an API request. */
    swiftLease?: string;
    /** Exact titles from the validated, unfiltered inventory for this launch. */
    backgroundJourneys?: readonly string[];
    args?: readonly string[];
    signal?: AbortSignal;
    environment?: NodeJS.ProcessEnv;
    /** A remote claim must become irrevocable only when execution is ready. */
    beforeLaunch?: () => Promise<void>;
    onStarted?: (pid: number) => void;
    onOutput?: (stream: "stdout" | "stderr", text: string) => void;
  },
) {
  if (options.trust !== "trusted-project")
    throw new Error("Project trust is required to execute e2e code");
  const launch = resolveE2ELaunch(options);
  options.signal?.throwIfAborted();
  const { root: projectRoot, executable } = await pinnedE2EProject(options.projectRoot);
  if (launch.captureSteps || launch.background || launch.desktopTrace) {
    const map = await readProjectMap(projectRoot);
    if (launch.desktopTrace && !map?.desktopTrace)
      throw Error("Desktop recording is not enabled in this project.");
    if (launch.captureSteps && !map?.captureSteps)
      throw Error("This project does not support step screenshots. Refresh tests.");
    if (launch.background) {
      const selected = options.backgroundJourneys ?? (map ? [...map.journeys.keys()] : []);
      if (!selected.length || selected.some((title) => !map?.journeys.get(title)?.background))
        throw Error("This selection does not support background runs. Refresh tests.");
    }
  }
  options.signal?.throwIfAborted();
  if (options.beforeLaunch) {
    await options.beforeLaunch();
    options.signal?.throwIfAborted();
  }
  return new Promise<{ exitCode: number | null; signal: NodeJS.Signals | null }>(
    (resolveRun, reject) => {
      const grouped = Boolean(options.beforeLaunch) && process.platform !== "win32";
      const child = spawn(process.execPath, [executable, "run", ...(options.args ?? [])], {
        cwd: projectRoot,
        detached: grouped,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...projectEnvironment(options.environment ?? process.env, launch),
          ...(options.swiftLease && { RELAY_E2E_SWIFT_LEASE: options.swiftLease }),
          ...(launch.desktopTrace && { RELAY_E2E_TRACE: "1" }),
          ...(options.fleetArtifact && { CI: "1", RELAY_FLEET_ARTIFACT: options.fleetArtifact }),
        },
      });
      const group = grouped ? watchProcessGroup(child) : undefined;
      if (child.pid) options.onStarted?.(child.pid);
      let escalation: ReturnType<typeof setTimeout> | undefined;
      const cancel = () => {
        if (group) return group.cancel();
        child.kill("SIGINT");
        if (options.beforeLaunch) {
          escalation ??= setTimeout(() => child.kill("SIGKILL"), 5000);
          escalation.unref();
        }
      };
      options.signal?.addEventListener("abort", cancel, { once: true });
      child.stdout.on("data", (chunk) => options.onOutput?.("stdout", String(chunk)));
      child.stderr.on("data", (chunk) => options.onOutput?.("stderr", String(chunk)));
      child.once("error", (error) => {
        clearTimeout(escalation);
        options.signal?.removeEventListener("abort", cancel);
        reject(error);
      });
      child.once("close", async (exitCode, signal) => {
        clearTimeout(escalation);
        options.signal?.removeEventListener("abort", cancel);
        const error = await group?.settled();
        if (error) return reject(error);
        resolveRun({ exitCode, signal });
      });
      if (options.signal?.aborted) cancel();
    },
  );
}
