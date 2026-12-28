import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { parseArgs } from "node:util";
import { fingerprint, rehearsalTarget } from "../src/fleet-plan.js";
import { readFleetParts, readPlan } from "../src/fleet-report.js";
import { readCredentials } from "../src/host-config.js";
import { hostClient, type HostCall } from "../src/host-http.js";
import type { HostJob, HostSnapshot } from "../src/host-model.js";

const help = `pnpm e2e:host:rehearse [--out NEW_DIR] [--tests 800] [--machines 5] [--fault] [--monitor | --web]
Exercise the loopback coordinator, separate worker processes and real E2E
runner using offline assertions. No desktop app or external service is used.
--fault deliberately fails one test. The command exits with the release verdict.
--web starts a local administrator website for this trial. Use pnpm fleet:web:demo to build and run it.
--monitor keeps the trial open for Fleet Web or Relay Desktop. Stop with Ctrl+C. Only an
explicit --out keeps the report after a monitored rehearsal ends.`;

function options() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      out: { type: "string" },
      tests: { type: "string" },
      machines: { type: "string" },
      fault: { type: "boolean" },
      monitor: { type: "boolean" },
      web: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return;
  const keys = tokens.flatMap((t) => (t.kind === "option" ? [t.name] : []));
  const tests = Number(values.tests ?? 800);
  const machines = Number(values.machines ?? Math.min(5, tests));
  if (
    new Set(keys).size !== keys.length ||
    (values.monitor && values.web) ||
    (values.out !== undefined && !values.out.trim()) ||
    !Number.isSafeInteger(tests) ||
    tests < 1 ||
    tests > 10000 ||
    !Number.isSafeInteger(machines) ||
    machines < 1 ||
    machines > Math.min(12, tests)
  )
    throw Error(help);
  return {
    out: values.out,
    tests,
    machines,
    fault: values.fault === true,
    monitor: values.monitor === true || values.web === true,
    web: values.web === true,
  };
}

async function loopbackPort() {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  await new Promise<void>((done, reject) => server.close((err) => (err ? reject(err) : done())));
  if (!address || typeof address === "string") throw Error("No local port for the rehearsal.");
  return address.port;
}

// Distinct checkouts and home directories exercise matching by content digest.
// The offline .app is a non-executable input and never launches a GUI.
async function fixture(root: string, slot: number, tests: number, fault: boolean) {
  const home = join(root, "host-" + slot);
  const project = join(home, "suite");
  const artifact = join(home, "Offline.app");
  await mkdir(join(project, "tests"), { recursive: true, mode: 0o700 });
  await mkdir(join(artifact, "Contents"), { recursive: true, mode: 0o700 });
  await symlink(
    resolve(import.meta.dirname, "../node_modules"),
    join(project, "node_modules"),
    "dir",
  );
  await writeFile(join(artifact, "Contents/Info.plist"), "offline fixture");
  await writeFile(
    join(project, "package.json"),
    JSON.stringify({ name: "relay-host-rehearsal", type: "module" }),
  );
  await writeFile(
    join(project, "e2e.config.ts"),
    `export default {targets:[{name:"${rehearsalTarget}",platform:"macos"}],cache:"off",workers:1,retries:0}`,
  );
  await writeFile(
    join(project, "tests/offline.e2e.ts"),
    `
    import {test,expect} from "e2e";
    import {readFile} from "node:fs/promises";
    import {join} from "node:path";
    for(let i=1;i<=${tests};i++) test("Offline host check "+i,async()=>{
      await test.step("Check the assigned build",async()=>{
        const build=await readFile(join(process.env.RELAY_FLEET_ARTIFACT,"Contents/Info.plist"),"utf8");
        expect(build).toBe("offline fixture");
      });
      await test.step("Verify the result",async()=>{
        expect(i !== ${fault ? 1 : 0}).toBe(true);
      });
    });
  `,
  );
  return {
    home,
    slot,
    inputs: [
      "--target",
      rehearsalTarget,
      "--project",
      project,
      "--artifact",
      artifact,
      "--trust-project",
    ],
  };
}

type Running = { child: ChildProcess; exited: Promise<number> };
function processes(signal: AbortSignal) {
  const active = new Set<Running>();
  function start(home: string, tool: "host" | "fleet" | "web", ...args: string[]) {
    signal.throwIfAborted();
    const entry =
      tool === "web"
        ? resolve(import.meta.dirname, "../../server/src/fleet-web/cli.ts")
        : join(import.meta.dirname, tool + ".ts");
    const child = spawn(
      process.execPath,
      ["--import", import.meta.resolve("tsx"), entry, ...args],
      {
        cwd: resolve(import.meta.dirname, ".."),
        env: { PATH: process.env.PATH, HOME: home, E2E_TELEMETRY_DISABLED: "1", CI: "1" },
        // Quiet the expected cancellation from idle demo workers. Their
        // supervisor checks every exit and reports unexpected termination.
        stdio: [
          "ignore",
          tool === "web" ? 2 : "ignore",
          args.includes("--watch") ? "ignore" : "inherit",
        ],
      },
    );
    const exited = new Promise<number>((done) => {
      child.once("error", () => done(3));
      child.once("close", (code) => done(code ?? 3));
    });
    const proc = { child, exited };
    active.add(proc);
    void exited.then(() => active.delete(proc));
    return proc;
  }
  async function run(home: string, tool: "host" | "fleet", command: string, ...args: string[]) {
    const code = await start(home, tool, command, ...args).exited;
    if (code !== 0 && !(command === "report" && [1, 3].includes(code)))
      throw Error(
        "Rehearsal " +
          command +
          " stopped with exit " +
          code +
          ". Check local Node, E2E and disk space.",
      );
    return code;
  }
  let stopping: Promise<void> | undefined;
  function stop() {
    return (stopping ??= terminate());
  }
  async function terminate() {
    await Promise.all(
      [...active].map(async ({ child, exited }) => {
        child.kill("SIGTERM");
        const timer = setTimeout(() => child.kill("SIGKILL"), 8000);
        try {
          await exited;
        } finally {
          clearTimeout(timer);
        }
      }),
    );
  }
  signal.addEventListener(
    "abort",
    () => {
      void stop();
    },
    { once: true },
  );
  return { run, start, stop };
}

async function ready(port: number, server: Running, signal: AbortSignal) {
  const until = Date.now() + 15000;
  while (Date.now() < until) {
    signal.throwIfAborted();
    if (server.child.exitCode !== null || server.child.signalCode !== null) break;
    try {
      const response = await fetch("http://127.0.0.1:" + port + "/health", {
        signal: AbortSignal.any([signal, AbortSignal.timeout(1000)]),
        redirect: "error",
      });
      if (response.status === 200 && ((await response.json()) as { ok?: boolean }).ok === true)
        return;
    } catch {
      /* Loopback may refuse connections while SQLite starts. */
    }
    await sleep(100, undefined, { signal });
  }
  throw Error("The local coordinator failed to start. Check the port and local storage.");
}

function shellPath(value: string) {
  if (/[\p{Cc}\p{Cs}]/u.test(value))
    throw Error("Use a temporary directory without control characters.");
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

async function previewCommand(root: string, role: "viewer" | "operator") {
  const variable = "RELAY_FLEET_" + role.toUpperCase();
  const other = role === "viewer" ? "RELAY_FLEET_OPERATOR" : "RELAY_FLEET_VIEWER";
  const port = await loopbackPort();
  return [
    "env -u " + other,
    variable + "=" + shellPath(join(root, "private", role + ".json")),
    "RELAY_URL=http://127.0.0.1:" + port,
    "RELAY_STATE_DIR=" + shellPath(join(root, role, "state")),
    "RELAY_RUNS_DIR=" + shellPath(join(root, role, "runs")),
    "RELAY_SKIP_BROWSER_WARMUP=1 RELAY_SKIP_MAP_BACKFILL=1",
    "pnpm --filter @relay/desktop preview",
  ].join(" ");
}

// Keep real workers available to exercise draining and re-enabling from
// Relay. A normal drain exits its process. Wait for explicit operator enable
// before starting a new one, and never restart an interrupted assignment.
async function monitor(
  root: string,
  server: Running,
  workers: Awaited<ReturnType<typeof fixture>>[],
  pool: ReturnType<typeof processes>,
  viewer: HostCall,
  signal: AbortSignal,
  web: boolean,
) {
  async function watch({ home, slot, inputs }: (typeof workers)[number]) {
    const name = "mac-" + slot;
    while (!signal.aborted) {
      const proc = pool.start(
        home,
        "host",
        "work",
        "--config",
        join(root, "private", name + ".json"),
        ...inputs,
        "--out",
        join(home, "receipts"),
        "--watch",
      );
      const code = await proc.exited;
      if (signal.aborted) return;
      if (code !== 0)
        throw Error("A trial worker stopped unexpectedly. Check local Node, E2E and disk space.");
      for (;;) {
        const status = await viewer<HostSnapshot>({ action: "status" }, signal);
        const worker = status.workers.find((w) => w.id === name);
        if (worker?.agent?.paired) {
          // The operator handed this slot to a supervisor. Never try to
          // restart the demo process with the retired bootstrap credential.
          if (!signal.aborted) await once(signal, "abort");
          return;
        }
        if (!worker || worker.quarantined || worker.jobId)
          throw Error("A trial worker needs inspection before restarting.");
        if (!worker.draining) break;
        await sleep(750, undefined, { signal });
      }
    }
  }
  const services = [server.exited];
  if (web) {
    console.error(
      "Open the local Fleet URL below. This temporary lab has one intentional failure. Press Ctrl+C to stop the website, workers and coordinator.",
    );
    services.push(
      pool.start(root, "web", "--operator", join(root, "private", "operator.json"), "--port", "0")
        .exited,
    );
  } else {
    const read = await previewCommand(root, "viewer");
    const manage = await previewCommand(root, "operator");
    console.error(
      "\nKeep this terminal open. In another terminal at the Relay checkout, choose one command.\n" +
        "\nView the trial in a browser\npnpm fleet:web --viewer " +
        shellPath(join(root, "private", "viewer.json")) +
        "\n" +
        "\nManage the trial in a browser\npnpm fleet:web --operator " +
        shellPath(join(root, "private", "operator.json")) +
        "\n" +
        "\nView the trial in Relay Desktop\n" +
        read +
        "\n" +
        "\nManage workers and investigations in Relay Desktop\n" +
        manage +
        "\n" +
        "\nBrowser  Follow the printed web address.\nDesktop  Open Fleet in Relay.\n" +
        "Quit the preview or web server, then press Ctrl+C here to remove the trial.",
    );
  }
  try {
    await Promise.race([...services, ...workers.map(watch)]);
    if (!signal.aborted) throw Error("A trial service stopped unexpectedly.");
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}

async function rehearse() {
  const flags = options();
  if (!flags) return console.log(help);
  const { tests, machines, fault } = flags;
  const tmp = await realpath(tmpdir());
  if (flags.out) await mkdir(resolve(flags.out), { mode: 0o700 });
  const root = await mkdtemp(join(tmp, "relay-host-trial-"));
  const out = flags.out
    ? resolve(flags.out)
    : flags.monitor
      ? root
      : await mkdtemp(join(tmp, "relay-host-results-"));
  const owner = await lstat(root);
  const abort = new AbortController();
  const cancel = () => abort.abort(Error("Rehearsal cancelled."));
  process.once("SIGTERM", cancel);
  process.once("SIGINT", cancel);
  const timeout = setTimeout(() => abort.abort(Error("Rehearsal timed out.")), 15 * 60000);
  timeout.unref();
  const signal = abort.signal;
  const pool = processes(signal);
  try {
    const port = await loopbackPort();
    const dir = join(root, "private");
    const config = (name: string) => ["--config", join(dir, name + ".json")];
    const plan = join(root, "plan");
    const workers = await Promise.all(
      Array.from({ length: machines }, (_, i) => fixture(root, i + 1, tests, fault)),
    );
    await pool.run(
      root,
      "host",
      "init",
      "--dir",
      dir,
      "--port",
      String(port),
      "--workers",
      String(machines),
      "--target",
      rehearsalTarget,
    );
    const server = pool.start(root, "host", "serve", ...config("server"));
    await ready(port, server, signal);
    await pool.run(
      workers[0].home,
      "fleet",
      "plan",
      ...workers[0].inputs,
      "--run",
      plan,
      "--machines",
      String(machines),
      "--batch",
      "20",
      "--minutes",
      "15",
      "--estimate-seconds",
      "1",
      "--minimum-tests",
      String(tests),
    );
    const digest = fingerprint(await readPlan(plan));
    const job = ["--job", "rehearsal"];
    await pool.run(root, "host", "submit", ...config("operator"), "--plan", plan, ...job);
    console.error(`Running ${tests} offline tests on ${machines} local worker processes.`);
    const outcomes = await Promise.allSettled(
      workers.map(({ home, inputs, slot }) =>
        pool.run(
          home,
          "host",
          "work",
          ...config("mac-" + slot),
          ...inputs,
          "--out",
          join(home, "receipts"),
        ),
      ),
    );
    const destination = join(out, "run");
    const verdict = await pool.run(
      root,
      "host",
      "report",
      ...config("operator"),
      ...job,
      "--out",
      destination,
    );
    // Check the exported evidence against the original plan, without
    // regenerating (and potentially repairing) the report under test.
    const { parts } = await readFleetParts(destination, undefined, digest);
    const cases = parts.flatMap((part) =>
      "tests" in part && !part.infrastructure && !part.late ? part.tests : [],
    );
    const summary = JSON.parse(await readFile(join(destination, "summary.json"), "utf8"));
    const host: HostJob = JSON.parse(await readFile(join(destination, "host.json"), "utf8"));
    const enrolled = new Set(host.shards.map((shard) => shard.worker).filter(Boolean));
    const viewer = hostClient(await readCredentials(join(dir, "viewer.json")));
    const live = await viewer<HostSnapshot>({ action: "status", jobId: "rehearsal" }, signal);
    const open = live.incidents?.filter((item) => item.state === "open") ?? [];
    console.log(
      JSON.stringify({
        offline: true,
        workers: machines,
        workersUsed: enrolled.size,
        openIncidents: open.length,
        completed: summary.completedCases,
        unclean: summary.uncleanCases,
        status: summary.status,
        output: destination,
      }),
    );
    for (const result of outcomes) if (result.status === "rejected") throw result.reason;
    if (
      !summary.offline ||
      host.digest !== digest ||
      host.status !== summary.status ||
      live.jobs[0]?.digest !== digest ||
      live.jobs[0]?.status !== summary.status ||
      open.length !== (fault ? 1 : 0) ||
      open.some((item) => item.lastJob !== host.id || item.affected !== 1) ||
      summary.planDigest !== digest ||
      cases.length !== tests ||
      cases.filter((item) => !item.clean).length !== summary.uncleanCases ||
      summary.completedCases !== tests ||
      summary.uncleanCases !== (fault ? 1 : 0) ||
      summary.status !== (fault ? "failed" : "passed") ||
      verdict !== (fault ? 1 : 0)
    )
      throw Error("The coordinator verdict differs from the expected offline workload.");
    process.exitCode = verdict;
    if (flags.monitor) {
      clearTimeout(timeout);
      signal.throwIfAborted();
      await monitor(root, server, workers, pool, viewer, signal, flags.web);
    }
  } finally {
    clearTimeout(timeout);
    if (!signal.aborted) abort.abort();
    await pool.stop();
    process.off("SIGTERM", cancel);
    process.off("SIGINT", cancel);
    const current = await lstat(root);
    if (current.isDirectory() && current.dev === owner.dev && current.ino === owner.ino)
      await rm(root, { recursive: true, maxRetries: 3 });
  }
}

rehearse().catch((error) => {
  console.error(error instanceof Error ? error.message : "Rehearsal failed.");
  process.exitCode = 3;
});
