import { realpath, stat, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { readSuite } from "./suite.js";
import { windowId } from "./host-schedule.js";
import { fingerprint } from "./fleet-plan.js";
import { readLabWorker } from "@relay/qa-lab";
import { readCredentials, readHostConfig } from "./host-config.js";
import { ensureHost, hostName } from "./host-model.js";

type PlannerService = {
  project: string;
  artifact: string;
  name: string;
  suite: string;
  machines: number;
  trust: "trusted-project";
};

type WorkerService = {
  project: string;
  artifact: string;
  target: string;
  directory: string;
  isolation: "workspace" | "dedicated";
  trust: "trusted-project";
};

function path(value: string) {
  ensureHost(
    typeof value === "string" && value.trim() && !/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value),
    "Choose a file path without control characters.",
  );
  return resolve(value);
}

function xml(value: string) {
  ensureHost(!/[\p{Cc}\p{Cs}\ufffe\uffff]/u.test(value), "Invalid service path.");
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

// The worker creates its receipts directory on first launch. Resolve existing
// parents to catch symlinks into either pinned input without creating anything.
async function receipts(directory: string): Promise<string> {
  try {
    const root = await realpath(directory);
    ensureHost((await stat(root)).isDirectory(), "Choose a directory for worker receipts.");
    return root;
  } catch (error) {
    const parent = dirname(directory);
    if ((error as NodeJS.ErrnoException).code !== "ENOENT" || parent === directory) throw error;
    return join(await receipts(parent), basename(directory));
  }
}

async function workerArgs(worker: WorkerService) {
  ensureHost(worker?.trust === "trusted-project", "Review the project and pass --trust-project.");
  ensureHost(
    worker.isolation === "workspace" || worker.isolation === "dedicated",
    "Choose workspace or dedicated isolation.",
  );
  ensureHost(
    typeof worker.target === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(worker.target),
    "Choose a public target name.",
  );
  const project = await realpath(path(worker.project));
  const artifact = await realpath(path(worker.artifact));
  const directory = await receipts(path(worker.directory));
  const build = await stat(artifact);
  ensureHost((await stat(project)).isDirectory(), "Choose a test project directory.");
  ensureHost(build.isDirectory() || build.isFile(), "Choose a local build.");
  ensureHost(
    [project, artifact].every((src) => directory !== src && !directory.startsWith(src + sep)),
    "Keep worker receipts outside the project and build.",
  );
  return [
    "--project",
    project,
    "--artifact",
    artifact,
    "--target",
    worker.target,
    "--out",
    directory,
    "--isolation",
    worker.isolation,
    "--trust-project",
    "--watch",
  ];
}

/** Write a review copy only. Credentials stay in the private files and all
 * arguments are passed directly to Node, without a shell or package manager. */
export async function writeHostService(input: {
  out: string;
  label: string;
  config: string;
  worker?: WorkerService;
  planner?: PlannerService;
}): Promise<void> {
  const { label, worker, planner } = input;
  ensureHost(!worker || !planner, "Use separate services for planning and execution.");
  ensureHost(hostName(label), "Choose a short public service label.");
  const out = path(input.out);
  const folder = await realpath(dirname(out));
  ensureHost(
    [dirname(out), folder].every((dir) => !/\/(LaunchAgents|LaunchDaemons)(\/|$)/i.test(dir)),
    "Choose a review folder outside LaunchAgents and LaunchDaemons.",
  );
  const config = path(input.config);
  const script = fileURLToPath(new URL("../scripts/host.ts", import.meta.url));
  const loader = import.meta.resolve("tsx");
  const args = [process.execPath, "--import", loader, script];
  let lab: string | undefined;
  if (planner !== undefined) {
    await readCredentials(config);
    ensureHost(planner.trust === "trusted-project", "Review the project and pass --trust-project.");
    windowId(planner.name, 0);
    ensureHost(
      Number.isSafeInteger(planner.machines) && planner.machines > 0 && planner.machines <= 128,
      "Choose 1–128 workers.",
    );
    const suite = await realpath(path(planner.suite));
    const digest = fingerprint(await readSuite(suite));
    const project = await realpath(path(planner.project));
    const artifact = await realpath(path(planner.artifact));
    const build = await stat(artifact);
    ensureHost(
      (await stat(project)).isDirectory() && (build.isDirectory() || build.isFile()),
      "Choose a project and local build.",
    );
    args.push(
      "schedule",
      "--config",
      config,
      "--suite",
      suite,
      "--suite-digest",
      digest,
      "--name",
      planner.name,
      "--project",
      project,
      "--artifact",
      artifact,
      "--machines",
      String(planner.machines),
      "--trust-project",
    );
  } else if (worker !== undefined) {
    await readCredentials(config);
    args.push("work", "--config", config, ...(await workerArgs(worker)));
    if (process.env.RELAY_QA_LAB_WORKER !== undefined) {
      lab = path(process.env.RELAY_QA_LAB_WORKER);
      await readLabWorker(lab);
    }
  } else {
    await readHostConfig(config);
    args.push("serve", "--config", config);
  }

  const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${xml(label)}</string>
  <key>WorkingDirectory</key><string>${xml(dirname(dirname(script)))}</string>
  <key>ProgramArguments</key><array>
${args.map((arg) => "    <string>" + xml(arg) + "</string>").join("\n")}
  </array>
${worker ? "  <key>LimitLoadToSessionType</key><string>Aqua</string>\n" : ""}${
    lab
      ? `  <key>EnvironmentVariables</key><dict>
    <key>RELAY_QA_LAB_WORKER</key><string>${xml(lab)}</string>
  </dict>
`
      : ""
  }  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>ThrottleInterval</key><integer>60</integer>
</dict></plist>
`;
  await writeFile(join(folder, basename(out)), plist, { flag: "wx", mode: 0o600 });
}
