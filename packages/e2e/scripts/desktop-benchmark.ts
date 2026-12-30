import { withDesktopHelper } from "./desktop-helper/build.js";
import { lstat, mkdir, readdir, rmdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import type { Report } from "e2e";
import type { DesktopTrace } from "../desktop/trace.ts";
import { journeys, routes } from "../examples/cursor-ide/navigation.ts";
import { readEvidence } from "../src/fleet-report.ts";
import { fingerprint, sha, treeDigest } from "../src/fleet-plan.ts";
import { atomicJson } from "../src/import-run.ts";
import { discoverE2EProject } from "../src/project.ts";
import { runE2EProject } from "../src/run-project.ts";
import { pinnedRunnerVersion } from "../src/runner-version.ts";

const root = resolve(import.meta.dirname, "../examples/cursor-ide");
const config = "e2e.config.ts";
// Pin both the journey and its file. No arbitrary regex, test code, or live
// project is accepted from CLI arguments.
const repeatable = {
  saved: "background",
  composer: "background",
  cancel: "navigation",
  workspace: "navigation",
  cloud: "navigation",
  local: "navigation",
  reopen: "review",
  freshAfterReview: "review",
  dismissPicker: "navigation",
  dismissEnvironment: "navigation",
  cloudReturn: "navigation",
  blankProject: "navigation",
} as const;
type Journey = keyof typeof repeatable;
type Mode = "background" | "foreground";
type Plan = {
  key: Journey;
  mode: Mode;
  repeat: number;
  out: string;
  dryRun: boolean;
  precompile: boolean;
};

const usage =
  "Use --case " +
  Object.keys(repeatable).join("|") +
  " --mode background|foreground --repeat 1..1000 --out NEW_NAME [--dry-run] [--precompile]";

export function parseBenchmark(args: string[]): Plan {
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      case: { type: "string" },
      mode: { type: "string", default: "background" },
      repeat: { type: "string" },
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      precompile: { type: "boolean" },
    },
  });
  const names = tokens.flatMap((t) => (t.kind === "option" ? [t.name] : []));
  const key = values.case as Journey;
  const mode = values.mode;
  if (
    !Object.hasOwn(repeatable, key) ||
    !values.repeat ||
    !/^(?:[1-9]\d{0,2}|1000)$/.test(values.repeat) ||
    !values.out ||
    !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(values.out) ||
    (mode !== "foreground" && mode !== "background") ||
    names.length !== new Set(names).size
  )
    throw Error(usage);
  if (mode === "background" && repeatable[key] !== "background")
    throw Error("This test requires an idle foreground desktop. No test was launched.");
  return {
    key,
    mode,
    repeat: Number(values.repeat),
    out: join(root, ".relay", "benchmarks", values.out),
    dryRun: !!values["dry-run"],
    precompile: !!values.precompile,
  };
}

export async function inventory(plan: Plan, signal: AbortSignal) {
  const title = journeys[plan.key].title;
  const file = "tests/" + repeatable[plan.key] + ".e2e.ts";
  const selection = [
    "--grep",
    "^" + title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$",
    "--target",
    "cursor",
    "--",
    file,
  ] as const;
  const background = plan.mode === "background" ? true : undefined;
  const pairs = await discoverE2EProject(root, config, signal, selection, undefined, background);
  const [pair] = pairs;
  if (
    pairs.length !== 1 ||
    pair.kind !== "test" ||
    pair.disposition !== "run" ||
    pair.title !== title ||
    pair.file !== file ||
    pair.target !== "cursor" ||
    !/^[a-f0-9]{64}$/.test(pair.id)
  )
    throw Error(
      "Expected exactly one runnable test. Check the saved demo pin and refresh the project.",
    );
  return { selection, id: pair.id, title, file, background } as const;
}

type Target = Awaited<ReturnType<typeof inventory>>;
type Environment = { build: string; platform: string; initialState: string };
type Measurement = {
  status: "passed" | "failed" | "blocked" | "interrupted";
  reason?: string;
  durationMs?: number;
  steps?: { key: string; durationMs: number; passed: boolean }[];
  failedAt?: string;
  environment?: Environment;
  reportDigest?: string;
};
const validMs = (value: number) => Number.isFinite(value) && value >= 0;
const blocked = (reason: string): Measurement => ({ status: "blocked", reason });

export function measure(
  key: Journey,
  id: string,
  run: Report["run"],
  exitCode: number | null,
): Measurement {
  const selected = run.results.filter((r) => r.selected);
  const [result] = selected;
  if (
    run.runner.name !== "e2e" ||
    run.runner.version !== pinnedRunnerVersion ||
    selected.length !== 1 ||
    run.results.some((row) => !row.selected && row.attempts.length) ||
    result.id !== id ||
    result.kind !== "test" ||
    result.targetId !== "cursor" ||
    result.platform !== "macos" ||
    result.titlePath.length !== 1 ||
    result.titlePath[0] !== journeys[key].title ||
    result.file !== "tests/" + repeatable[key] + ".e2e.ts" ||
    result.attempts.length !== 1 ||
    result.repeat !== 0 ||
    result.attempts[0].index !== 0
  )
    return blocked("Unverified selection or attempt count. Refresh the test inventory.");
  const [attempt] = result.attempts;
  const named = attempt.steps.filter((step) => step.api === "test.step");
  const expected = journeys[key].steps;
  if (
    !validMs(attempt.durationMs) ||
    named.some(
      (step, i) =>
        !validMs(step.durationMs) || !expected[i] || routes[expected[i]].action !== step.label,
    )
  )
    return blocked("Test steps changed. Review the journey map.");
  const steps = named.map((step, i) => ({
    key: expected[i],
    durationMs: step.durationMs,
    passed: step.status === "passed",
  }));
  const timing = {
    durationMs: attempt.durationMs,
    steps,
    failedAt: steps.find((s) => !s.passed)?.key,
  };
  if (run.status === "interrupted") return { status: "interrupted", ...timing };
  if (attempt.error?.code === "ENGINE_FAILURE" && /\bUnlock this Mac\b/.test(attempt.error.message))
    return {
      ...blocked(
        "Mac locked or inactive. Unlock the runner's macOS session and start a new benchmark.",
      ),
      ...timing,
    };
  if (attempt.error?.message?.includes("Unsafe starting state"))
    return {
      ...blocked("A draft or dialog is open. Inspect the app before continuing."),
      ...timing,
    };
  if (
    attempt.error?.code === "ASSERTION_FAILED" &&
    attempt.status === "failed" &&
    run.status === "failed" &&
    attempt.cleanup === "complete" &&
    !attempt.secondaryErrors.length &&
    !run.errors.length
  )
    return {
      status: "failed",
      reason: "An assertion failed. Compare the recorded step with a passing attempt.",
      ...timing,
    };
  if (
    run.status !== "passed" ||
    run.exitCode !== 0 ||
    exitCode !== 0 ||
    result.status !== "passed" ||
    attempt.status !== "passed" ||
    attempt.error ||
    attempt.secondaryErrors.length ||
    run.errors.length ||
    attempt.cleanup !== "complete" ||
    named.length !== expected.length ||
    steps.some((s) => !s.passed)
  )
    return {
      ...blocked("Check the worker, permissions and local report before restarting."),
      ...timing,
    };
  return { status: "passed", ...timing };
}

export async function readBenchmarkEnvironment(
  output: string,
  id: string,
): Promise<Environment | undefined> {
  const results = join(output, "results");
  if (!(await lstat(results)).isDirectory()) return;
  const dirs = (await readdir(results, { withFileTypes: true })).filter(
    (d) => d.isDirectory() && d.name.endsWith("-" + id.slice(0, 16)),
  );
  if (dirs.length !== 1) return;
  const attempt = join(results, dirs[0].name, "attempt-1");
  if (!(await lstat(attempt)).isDirectory()) return;
  const path = join(attempt, "desktop-trace.json");
  const trace: DesktopTrace = JSON.parse((await readEvidence(path, 1024 * 1024)).toString());
  const initialState = trace.states[0]?.id;
  if (
    trace.version !== 1 ||
    trace.mode !== "metadata" ||
    typeof initialState !== "string" ||
    !/^[a-f0-9]{16}$/.test(initialState) ||
    typeof trace.build !== "string" ||
    typeof trace.platform !== "string" ||
    !/^[0-9][a-zA-Z0-9.+_-]{0,47}( \([0-9][a-zA-Z0-9.+_-]{0,47}\))?$/.test(trace.build) ||
    !/^macOS \d+\.\d+\.\d+ (arm64|x86_64)$/.test(trace.platform)
  )
    return;
  return { build: trace.build, platform: trace.platform, initialState };
}

export function summarize(samples: Measurement[], planned: number) {
  const passed = samples.filter((s) => s.status === "passed");
  const times = passed.flatMap((s) => s.durationMs ?? []).sort((a, b) => a - b);
  const environments = new Set(samples.map((s) => fingerprint(s.environment ?? null)));
  const comparable = environments.size === 1 && samples.every((s) => s.environment);
  const finished = samples.length === planned;
  const rate = samples.length ? passed.length / samples.length : undefined;
  return {
    planned,
    attempted: samples.length,
    passed: passed.length,
    failed: samples.filter((s) => s.status === "failed").length,
    blocked: samples.filter((s) => s.status === "blocked").length,
    interrupted: samples.filter((s) => s.status === "interrupted").length,
    remaining: planned - samples.length,
    firstPassRate: rate,
    comparable,
    p50Ms: times[Math.ceil(times.length * 0.5) - 1],
    p95Ms: times[Math.ceil(times.length * 0.95) - 1],
    assessment:
      !finished ||
      !comparable ||
      planned < 100 ||
      samples.some((s) => s.status === "blocked" || s.status === "interrupted")
        ? "insufficient-evidence"
        : rate !== undefined && rate >= 0.99
          ? "met"
          : "missed",
  };
}

async function source(key: Journey) {
  return fingerprint(
    await Promise.all([
      treeDigest(root, true),
      treeDigest(resolve(root, "../../desktop"), true),
      treeDigest(resolve(root, "../cursor-message"), true),
      ...(key === "saved" || key === "reopen"
        ? [readEvidence(join(root, ".relay/review"), 32).then(sha)]
        : []),
    ]),
  );
}

async function launch(
  plan: Plan,
  target: Target,
  output: string,
  signal: AbortSignal,
  digest: string,
  swiftLease?: string,
): Promise<Measurement> {
  let diagnostic: string | undefined;
  const code = await runE2EProject({
    trust: "trusted-project",
    projectRoot: root,
    swiftLease,
    background: target.background,
    backgroundJourneys: [target.title],
    signal,
    environment: { ...process.env, RELAY_IDE_CAPTURE: "0" },
    args: [
      "--config",
      config,
      "--output",
      output,
      "--workers",
      "1",
      "--retries",
      "0",
      ...target.selection,
    ],
    onOutput: (_stream, text) => {
      diagnostic ??= text.match(
        /\b(?:INVALID_CONFIG|NO_TESTS|ENGINE_FAILURE|POLICY_DENIED|INVALID_ARGUMENT|UNSUPPORTED_CAPABILITY)\b/,
      )?.[0];
    },
    beforeLaunch: async () => {
      if ((await source(plan.key)) !== digest)
        throw Error("The project changed during the benchmark.");
    },
  });
  if (signal.aborted) return { status: "interrupted" };
  const report = await readEvidence(join(output, "report.json"), 16 * 1024 * 1024).catch(
    () => undefined,
  );
  if (!report)
    return blocked(
      "No readable report (" +
        (diagnostic ?? code.signal ?? "exit " + code.exitCode) +
        "). Check the pinned runner and project configuration.",
    );
  const measurement = measure(
    plan.key,
    target.id,
    JSON.parse(report.toString()).run,
    code.exitCode,
  );
  const environment = await readBenchmarkEnvironment(output, target.id).catch(() => undefined);
  const fields = { environment, reportDigest: sha(report) };
  if (measurement.status === "passed" && !environment)
    return {
      ...measurement,
      ...fields,
      ...blocked("Missing app build, platform or starting state. Inspect the desktop trace."),
    };
  if ((await source(plan.key)) !== digest)
    return {
      ...measurement,
      ...fields,
      ...blocked("Project or pin changed during the run. Start a new benchmark."),
    };
  return { ...measurement, ...fields };
}

// No interactive test may inherit an unknown desktop after a failure.
export function canContinue(key: Journey, sample: Measurement) {
  return sample.status === "passed" || (key === "saved" && sample.status === "failed");
}

async function main(args: string[]) {
  const plan = parseBenchmark(args);
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  const target = await inventory(plan, AbortSignal.any([stop.signal, AbortSignal.timeout(30_000)]));
  if (plan.dryRun) {
    console.log("Verified selection", target.title, plan.mode, plan.repeat);
    return;
  }
  const local = join(root, ".relay");
  for (const dir of [local, join(local, "benchmarks")]) {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    if (!(await lstat(dir)).isDirectory())
      throw Error("Benchmark directories cannot be symbolic links.");
  }
  const lock = join(local, "desktop-benchmark.lock");
  await mkdir(lock, { mode: 0o700 }).catch(() => {
    throw Error("Check for an active benchmark before clearing .relay/desktop-benchmark.lock.");
  });
  try {
    await mkdir(plan.out, { mode: 0o700 });
    console.log("Private evidence", plan.out);
    const digest = await source(plan.key);
    const samples: Measurement[] = [];
    await withDesktopHelper(plan.precompile, stop.signal, async ({ lease, setupMs }) => {
      const metadata = {
        version: 1,
        precompileRequested: plan.precompile,
        helper: lease ? "compiled" : "interpreted",
        helperBuildMs: setupMs,
        purpose: "benchmark",
        case: plan.key,
        mode: plan.mode,
        runner: pinnedRunnerVersion,
        digest,
        startedAt: Date.now(),
      };
      const save = () =>
        atomicJson(join(plan.out, "summary.json"), {
          ...metadata,
          summary: summarize(samples, plan.repeat),
          samples,
        });
      await save();
      for (let number = 1; number <= plan.repeat && !stop.signal.aborted; number++) {
        const output = join(plan.out, String(number));
        const sample = await launch(
          plan,
          target,
          output,
          AbortSignal.any([stop.signal, AbortSignal.timeout(240_000)]),
          digest,
          lease,
        ).catch((): Measurement =>
          stop.signal.aborted
            ? { status: "interrupted" }
            : blocked("Could not verify execution. Inspect the project, pin and private report."),
        );
        samples.push(sample);
        await save();
        console.log(
          number + "/" + plan.repeat,
          sample.status,
          sample.durationMs ?? "-",
          "ms",
          sample.failedAt ?? "",
          sample.reason ?? "",
        );
        if (!canContinue(plan.key, sample)) break;
      }
      const stats = summarize(samples, plan.repeat);
      console.log(JSON.stringify(stats));
      if (stop.signal.aborted) process.exitCode = 130;
      else if (stats.passed !== stats.planned || !stats.comparable) process.exitCode = 1;
    });
  } finally {
    await rmdir(lock);
  }
}

if (import.meta.main)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : "Benchmark failed.");
    process.exitCode = 2;
  });
