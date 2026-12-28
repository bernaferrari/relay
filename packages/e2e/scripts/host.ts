import { parseArgs } from "node:util";
import { join, resolve } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { initHost, readCredentials, readHostConfig } from "../src/host-config.js";
import { hostClient, startCoordinator, startHostViewer, type HostCall } from "../src/host-http.js";
import { ensureHost, HostError, type HostSnapshot, type HostJob } from "../src/host-model.js";
import { reconfigureHost } from "../src/host-queue.js";
import { writeHostService } from "../src/host-service.js";
import { openHostStorage } from "../src/host-storage.js";
import { exportHost, workHost } from "../src/host-client.js";
import { readPlan } from "../src/fleet-report.js";
import { createFleet } from "../src/fleet.js";
import { fingerprint } from "../src/fleet-plan.js";
import { readTimings } from "../src/host-timing.js";
import { readSuite, utcStart, validTick } from "../src/suite.js";
import {
  auditWindows,
  runSchedule,
  scheduledJob,
  waitForHost,
  windowId,
} from "../src/host-schedule.js";
import { pruneEvidence } from "../src/host-retention.js";

const usage = `Relay self-hosted fleet
  init --dir NEW_DIR [--url HTTPS_ORIGIN] [--workers 5] [--target NAME ...] [--port 8790] [--database FILE]
  serve --config server.json
  reconfigure --config SERVER.json --confirm-offline
  launchd --config FILE --label LABEL --out NEW_PLIST [--project DIR --artifact BUILD --target NAME --directory DIR --trust-project --isolation workspace|dedicated]
  launchd --config operator.json --label LABEL --out NEW_PLIST --suite FILE --name SUITE_ID --machines N --project DIR --artifact BUILD --trust-project
  backup --config server.json --out NEW_FILE
  restore --config NEW_SERVER.json --from BACKUP_FILE
  submit --config operator.json --job RUN_ID --plan PLAN_DIR
  prune --config server.json --before YYYY-MM-DD [--confirm-delete]
  doctor --config viewer.json --suite SUITE.json --machines N
  audit --config viewer.json --name SUITE_ID --suite SUITE.json [--windows 8]
  tick|schedule --config operator.json --name SUITE_ID --suite SUITE.json --project DIR --artifact BUILD --machines N --trust-project [--previous RUN_DIR]
  work --config mac-1.json --project DIR --artifact BUILD --target NAME --out DIR --trust-project [--isolation workspace|dedicated] [--watch]
  status --config viewer.json [--job RUN_ID]
  monitor --config viewer.json
  events --config operator.json [--job RUN_ID]
  review --config operator.json --incident ID --job LAST_JOB --owner LABEL --decision assign|resolve
  report --config operator.json --job RUN_ID --out NEW_DIR [--previous RUN_DIR] [--wait]
  drain|enable --config operator.json --worker NAME
  cancel --config operator.json --job RUN_ID
  acknowledge --config operator.json --job RUN_ID --index NUMBER --worker NAME --confirm-stopped [--recovery-id ID]`;

const flags = {
  init: "dir url workers target port database",
  serve: "config",
  reconfigure: "config confirm-offline",
  launchd:
    "config label out project artifact target directory trust-project isolation suite name machines",
  events: "config job",
  review: "config incident job owner decision",
  backup: "config out",
  restore: "config from",
  submit: "config job plan",
  tick: "config name suite project artifact machines trust-project previous",
  schedule: "config name suite project artifact machines trust-project previous suite-digest",
  audit: "config name suite windows",
  doctor: "config suite machines",
  prune: "config before confirm-delete",
  work: "config project artifact target out trust-project isolation watch",
  status: "config job",
  monitor: "config",
  report: "config job out previous wait",
  drain: "config worker",
  enable: "config worker",
  cancel: "config job",
  acknowledge: "config job worker index confirm-stopped recovery-id",
};
const print = (value: unknown) => console.log(JSON.stringify(value));
function parse(command: keyof typeof flags, args: string[]) {
  const available = flags[command].split(" ");
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: Object.fromEntries(
      available.map((name) => [
        name,
        {
          type: [
            "trust-project",
            "watch",
            "confirm-stopped",
            "confirm-offline",
            "confirm-delete",
            "wait",
          ].includes(name)
            ? ("boolean" as const)
            : ("string" as const),
          multiple: name === "target" && command === "init",
        },
      ]),
    ),
  });
  const seen = new Set<string>();
  for (const token of tokens)
    if (token.kind === "option") {
      if (seen.has(token.name) && !(command === "init" && token.name === "target"))
        throw Error("Repeated option --" + token.name);
      seen.add(token.name);
    }
  function required(name: string, fallback?: string) {
    const value = values[name] ?? fallback;
    if (typeof value !== "string" || !value.trim()) throw Error("Supply --" + name);
    return value;
  }
  function integer(name: string, fallback?: string) {
    const value = required(name, fallback);
    if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(Number(value)))
      throw Error("Use a positive integer for --" + name);
    return Number(value);
  }
  return { values, required, integer };
}

async function scheduled(call: HostCall, options: ReturnType<typeof parse>, continuous: boolean) {
  const { values, required, integer } = options;
  const name = required("name");
  const suite = await readSuite(resolve(required("suite")));
  if (values["suite-digest"] !== undefined)
    ensureHost(
      fingerprint(suite) === required("suite-digest"),
      "The reviewed schedule changed. Regenerate the scheduler service after review.",
    );
  const project = resolve(required("project")),
    artifact = resolve(required("artifact")),
    machines = integer("machines");
  const controller = new AbortController();
  const signal = controller.signal;
  async function planWindow(start: number) {
    const deadline = start + suite.periodMinutes * 60000;
    const jobId = windowId(name, start);
    const root = await mkdtemp(join(tmpdir(), "relay-planner-"));
    try {
      const run = join(root, "plan");
      await createFleet({
        run,
        project,
        artifact,
        target: suite.target,
        machines,
        minutes: suite.periodMinutes,
        deadline,
        minimumTests: suite.minimumTests,
        batch: suite.batch,
        estimateSeconds: suite.estimateSeconds,
        scheduleTiming: {
          reserveMs: suite.reserveMinutes * 60000,
          overheadMs: suite.overheadSeconds * 1000,
          load: (projectDigest) =>
            readTimings(call, { name, target: suite.target, projectDigest }, signal),
        },
        selectionDigest: suite.selectionDigest,
        previous: values.previous ? resolve(required("previous")) : undefined,
        trust: "trusted-project",
      });
      const plan = await readPlan(run);
      signal.throwIfAborted();
      return await call<HostJob>(
        { action: "submit", jobId, plan, digest: fingerprint(plan), schedule: { start, name } },
        signal,
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
  if (!continuous) {
    const now = Date.now(),
      start = utcStart(suite, now);
    ensureHost(validTick(start, now), "Run tick within two minutes of its UTC boundary.");
    return print((await scheduledJob(call, name, suite, start)) ?? (await planWindow(start)));
  }
  ensureHost(machines <= 128, "Choose up to 128 workers.");
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    await runSchedule({ name, suite, plan: planWindow, call, emit: print, signal });
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

async function main([op, ...args]: string[]) {
  if (!op || op === "--help" || args.includes("--help")) return console.log(usage);
  if (!Object.hasOwn(flags, op)) throw Error(usage);
  const command = op as keyof typeof flags;
  const options = parse(command, args);
  const { values, required, integer } = options;
  if (command === "init") {
    print(
      await initHost({
        dir: required("dir"),
        url: values.url === undefined ? undefined : required("url"),
        targets: (values.target as string[] | undefined) ?? ["macOS"],
        workers: integer("workers", "1"),
        port: integer("port", "8790"),
        database: values.database === undefined ? undefined : required("database"),
      }),
    );
    return;
  }
  const config = resolve(required("config"));
  if (command === "launchd") {
    const worker = [
      "project",
      "artifact",
      "target",
      "directory",
      "trust-project",
      "isolation",
    ].some((key) => values[key] !== undefined);
    const service = { config, label: required("label"), out: required("out") };
    if (["suite", "name", "machines"].some((key) => values[key] !== undefined)) {
      ensureHost(
        ["target", "directory", "isolation"].every((key) => values[key] === undefined),
        "Use separate services for planning and execution.",
      );
      ensureHost(values["trust-project"] === true, "Review the project and pass --trust-project.");
      await writeHostService({
        ...service,
        planner: {
          name: required("name"),
          project: required("project"),
          artifact: required("artifact"),
          suite: required("suite"),
          machines: integer("machines"),
          trust: "trusted-project",
        },
      });
    } else if (worker) {
      ensureHost(values["trust-project"] === true, "Review the project and pass --trust-project.");
      const isolation = required("isolation", "workspace");
      ensureHost(
        isolation === "workspace" || isolation === "dedicated",
        "Choose workspace or dedicated isolation.",
      );
      await writeHostService({
        ...service,
        worker: {
          project: required("project"),
          artifact: required("artifact"),
          target: required("target"),
          directory: required("directory"),
          isolation,
          trust: "trusted-project",
        },
      });
    } else await writeHostService(service);
    return print({ saved: true, installed: false });
  }
  if (
    command === "serve" ||
    command === "backup" ||
    command === "prune" ||
    command === "restore" ||
    command === "reconfigure"
  ) {
    if (command === "reconfigure")
      ensureHost(
        values["confirm-offline"] === true,
        "Stop workers and coordinators before using --confirm-offline.",
      );
    const settings = await readHostConfig(config);
    const storage = await openHostStorage(settings.storage);
    try {
      if (command === "reconfigure") {
        await reconfigureHost(storage, settings);
        return print({ reconfigured: true, draining: true });
      }
      if (command === "prune") {
        const date = required("before");
        const cutoff = Date.parse(date + "T00:00:00Z");
        ensureHost(
          /^\d{4}-\d{2}-\d{2}$/.test(date) &&
            Number.isFinite(cutoff) &&
            new Date(cutoff).toISOString().slice(0, 10) === date,
          "Choose a date in YYYY-MM-DD format.",
        );
        return print(
          await storage.transaction((tx) =>
            pruneEvidence(tx, cutoff, values["confirm-delete"] === true),
          ),
        );
      }
      if (command === "backup") {
        await storage.backup(resolve(required("out")));
        print({ saved: true });
        return;
      }
      if (command === "restore") {
        await storage.restore(resolve(required("from")));
        print({ restored: true, reviewRequired: true });
        return;
      }
      const service = await startCoordinator(settings, storage);
      print({ url: "http://127.0.0.1:" + service.port, workers: settings.workers.length });
      await new Promise<void>((resolve) => {
        process.once("SIGINT", () => resolve());
        process.once("SIGTERM", () => resolve());
      });
      await service.close();
    } finally {
      await storage.close();
    }
    return;
  }
  const call = hostClient(await readCredentials(config));
  if (command === "doctor") {
    const { checkFleet } = await import("../src/host-doctor.js");
    const report = await checkFleet(
      call,
      await readSuite(resolve(required("suite"))),
      integer("machines"),
    );
    print(report);
    if (!report.fits) process.exitCode = 3;
    return;
  }
  if (command === "audit") {
    const result = await auditWindows(
      call,
      required("name"),
      await readSuite(resolve(required("suite"))),
      integer("windows", "8"),
    );
    print(result);
    if (!result.healthy) process.exitCode = 3;
    return;
  }
  if (command === "events")
    return print(
      await call({
        action: "events",
        jobId: values.job === undefined ? undefined : required("job"),
      }),
    );
  if (command === "review") {
    const decision = required("decision");
    ensureHost(decision === "assign" || decision === "resolve", "Choose assign or resolve.");
    return print(
      await call({
        action: "review",
        decision,
        jobId: required("job"),
        owner: required("owner"),
        id: required("incident"),
      }),
    );
  }
  if (command === "status")
    return print(
      await call<HostSnapshot>({
        action: "status",
        jobId: values.job === undefined ? undefined : required("job"),
      }),
    );
  if (command === "monitor") {
    const { server, url } = await startHostViewer(call);
    console.log(url);
    const stop = () => server.close();
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    return;
  }
  if (command === "drain" || command === "enable")
    return print(await call({ action: command, worker: required("worker") }));
  if (command === "acknowledge") {
    ensureHost(
      values["confirm-stopped"] === true,
      "Inspect the worker, targets and side effects before using --confirm-stopped.",
    );
    return print(
      await call({
        action: command,
        worker: required("worker"),
        jobId: required("job"),
        index: integer("index"),
        recoveryId: values["recovery-id"] === undefined ? undefined : required("recovery-id"),
      }),
    );
  }
  if (command === "cancel") return print(await call({ action: command, jobId: required("job") }));
  if (command === "submit") {
    const plan = await readPlan(resolve(required("plan")));
    return print(
      await call({ action: command, jobId: required("job"), plan, digest: fingerprint(plan) }),
    );
  }
  if (command === "report") {
    if (values.wait) await waitForHost(call, required("job"));
    const result = await exportHost(
      call,
      required("job"),
      resolve(required("out")),
      values.previous === undefined ? undefined : resolve(required("previous")),
    );
    print(result);
    process.exitCode = result.status === "passed" ? 0 : result.status === "failed" ? 1 : 3;
    return;
  }
  ensureHost(
    values["trust-project"] === true,
    "Review the project and pass --trust-project before running code.",
  );
  if (command === "tick" || command === "schedule")
    return scheduled(call, options, command === "schedule");
  const isolation = required("isolation", "workspace");
  ensureHost(
    isolation === "dedicated" || isolation === "workspace",
    "Choose workspace or dedicated isolation.",
  );
  const controller = new AbortController();
  const stop = () =>
    controller.abort(Error("Worker stopped. Check the coordinator for any held assignments."));
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const summary = await workHost(call, {
    project: resolve(required("project")),
    artifact: resolve(required("artifact")),
    target: required("target"),
    directory: resolve(required("out")),
    watch: values.watch === true,
    signal: controller.signal,
    isolation,
    trust: "trusted-project",
    onEvent: print,
  });
  print(summary);
  if (summary.state === "mismatch") process.exitCode = 3;
}
main(process.argv.slice(2)).catch((error: unknown) => {
  const code = (error as NodeJS.ErrnoException)?.code;
  console.error(
    code === "EEXIST"
      ? "Use a new output path."
      : code?.startsWith("ERR_PARSE_ARGS")
        ? usage
        : error instanceof HostError
          ? error.message
          : error instanceof Error
            ? error.message.replace(/postgres(?:ql)?:\/\/[^\s]+/gi, "[private database]")
            : "Coordinator command failed.",
  );
  process.exitCode = 2;
});
