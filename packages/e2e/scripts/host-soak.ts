import { spawn } from "node:child_process";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { parseArgs } from "node:util";
import { atomicJson } from "../src/import-run.js";

const usage = `pnpm e2e:host:soak --out NEW_DIR (--hours 1..72 | --cycles 1..10000) [--windows 1..56]
Run offline fault-injection and accelerated 800-case scheduling checks on one host.
One cycle finishes every scenario. Default is eight virtual three-hour windows per cycle.
No existing credentials, devices or coordinator are used. Press Ctrl+C to stop.`;
const cycleLimit = 10 * 60 * 1000;
type Phase = "faults" | "windows";
type Failure = Phase | "cancelled" | "timeout" | "interrupted";
type Options = { out: string; hours?: number; cycles?: number; windows: number };
function options(): Options | undefined {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      out: { type: "string" },
      hours: { type: "string" },
      cycles: { type: "string" },
      windows: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return;
  const names = tokens.flatMap((t) => (t.kind === "option" ? [t.name] : []));
  if (
    !values.out?.trim() ||
    new Set(names).size !== names.length ||
    (values.hours === undefined) === (values.cycles === undefined)
  )
    throw Error();
  function amount(raw: string | undefined, max: number) {
    if (raw === undefined) return;
    if (!/^[1-9]\d*$/.test(raw) || Number(raw) > max) throw Error();
    return Number(raw);
  }
  return {
    out: resolve(values.out),
    hours: amount(values.hours, 72),
    cycles: amount(values.cycles, 10000),
    windows: amount(values.windows, 56) ?? 8,
  };
}

// Each phase gets a separate home and journal. A long soak never accumulates
// credentials, worker profiles or raw test reports in the output directory.
async function run(phase: Phase, windows: number, signal: AbortSignal) {
  const root = await realpath(await mkdtemp(join(tmpdir(), "relay-soak-")));
  try {
    signal.throwIfAborted();
    const file = phase === "windows" ? "host-endurance-windows.test.ts" : "host-endurance.test.ts";
    const child = spawn(
      process.execPath,
      [
        "--import",
        import.meta.resolve("tsx"),
        "--test",
        "--test-reporter=tap",
        resolve(import.meta.dirname, "../src", file),
      ],
      {
        detached: true,
        env: {
          PATH: process.env.PATH,
          HOME: root,
          TMPDIR: root,
          CI: "1",
          E2E_TELEMETRY_DISABLED: "1",
          RELAY_HOST_TEST_CYCLES: "1",
          RELAY_HOST_TEST_WINDOWS: String(windows),
        },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    const closed = new Promise<number | null>((done) => {
      child.once("error", () => done(null));
      child.once("close", (code) => done(code));
    });
    // Validate the test runner actually executed all required scenarios and
    // report only aggregate counts. Never forward arbitrary child diagnostics.
    let tail = "";
    child.stdout.on("data", (bytes) => {
      tail = (tail + bytes.toString()).slice(-4096);
    });
    const terminate = (sig: NodeJS.Signals) => {
      if (!child.pid) return;
      try {
        process.kill(-child.pid, sig);
      } catch {
        /* already closed */
      }
    };
    let force: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      terminate("SIGTERM");
      force = setTimeout(() => terminate("SIGKILL"), 5000);
    };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    try {
      const code = await closed;
      signal.throwIfAborted();
      const passed = Number(/^# pass (\d+)$/m.exec(tail)?.[1]);
      return (
        code === 0 &&
        passed >= (phase === "windows" ? 1 : 4) &&
        /^# skipped 0$/m.test(tail) &&
        /^# todo 0$/m.test(tail)
      );
    } finally {
      signal.removeEventListener("abort", stop);
      clearTimeout(force);
      if (signal.aborted) terminate("SIGKILL");
    }
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function soak({ out, hours, cycles, windows }: Options) {
  await mkdir(out, { mode: 0o700 });
  const cancellation = new AbortController();
  const stop = () => cancellation.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  const startedAt = Date.now();
  const started = performance.now();
  const recentMs: number[] = [];
  let completed = 0,
    slowestMs = 0;
  const checkpoint = async (
    state: "running" | "passed" | "failed" | "cancelled",
    phase?: Phase,
    failure?: Failure,
  ) => {
    const status = {
      version: 1,
      state,
      startedAt: new Date(startedAt).toISOString(),
      updatedAt: new Date().toISOString(),
      elapsedSeconds: Math.floor((performance.now() - started) / 1000),
      requestedHours: hours,
      requestedCycles: cycles,
      phase,
      failure,
      completed,
      slowestMs,
      recentMs,
      windowsPerCycle: windows,
      verifiedSyntheticCases: completed * windows * 800,
      virtualWindows: completed * windows,
    };
    await atomicJson(join(out, "status.json"), status);
    return status;
  };
  try {
    let failure: Failure | undefined;
    while (
      cycles !== undefined ? completed < cycles : performance.now() - started < hours! * 3600000
    ) {
      const timer = AbortSignal.timeout(cycleLimit);
      const signal = AbortSignal.any([cancellation.signal, timer]);
      const since = performance.now();
      const wall = Date.now();
      for (const phase of ["faults", "windows"] as const) {
        await checkpoint("running", phase);
        const ok = await run(phase, windows, signal).catch(() => false);
        if (cancellation.signal.aborted) failure = "cancelled";
        else if (timer.aborted || performance.now() - since >= cycleLimit) failure = "timeout";
        else if (!ok) failure = phase;
        // A sleeping host or clock jump cannot establish continuous uptime.
        else if (
          Math.abs(Date.now() - wall - (performance.now() - since)) > 30000 ||
          Date.now() - wall >= cycleLimit
        )
          failure = "interrupted";
        if (failure) break;
      }
      if (failure) break;
      completed++;
      const duration = Math.ceil(performance.now() - since);
      slowestMs = Math.max(slowestMs, duration);
      recentMs.push(duration);
      if (recentMs.length > 24) recentMs.shift();
      if (completed === 1 || completed % 10 === 0)
        console.error("Verified " + completed + " offline cycles.");
    }
    if (cancellation.signal.aborted) failure = "cancelled";
    const final = await checkpoint(
      failure === "cancelled" ? "cancelled" : failure ? "failed" : "passed",
      undefined,
      failure,
    );
    console.log(JSON.stringify(final));
    process.exitCode = failure === "cancelled" ? 130 : failure ? 1 : 0;
  } finally {
    process.off("SIGINT", stop);
    process.off("SIGTERM", stop);
  }
}

async function main() {
  const args = options();
  if (!args) return console.log(usage);
  await soak(args);
}
main().catch(() => {
  console.error("Choose a new writable directory and valid soak options.\n" + usage);
  process.exitCode = 2;
});
