/**
 * `relay ci`: run every ready Test of an App, wait for each verdict, print
 * one table in Test order, and exit 0 (all passed), 1 (a Test failed), or 3
 * (Relay could not run something). The same verdicts go to --output/--junit.
 *
 * Independent Tests start together instead of strictly one after another:
 * the server already serializes what genuinely shares state (one physical
 * device, one account fixture, one invoked Lane, restrictive declared
 * effects), so queueing everything serially here only ever added wall-clock
 * time to unsigned browser suites. Starts are bounded so a cancellation
 * still leaves most of the suite unstarted rather than orphaned.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import type { AppMap, AppMapScenarioTest } from "@relay/protocol";
import type { RunTestOutcomeIntent, WorkflowSnapshot } from "@relay/workflows";
import { createRelayOutcomeJobs } from "@relay/workflow-runners/outcomes";
import {
  canReproduce,
  formatInvestigations,
  investigateSuite,
  type CiInvestigation,
} from "./ci-investigations.js";
import { formatRepairs, proposeCiRepairs, type RepairReport } from "./ci-repair.js";
import {
  prepareRepairVerification,
  verifyRepairRun,
  formatRepairVerification,
  type RepairVerification,
} from "./ci-verify-repair.js";
import { shardSuite, type PoolOptions } from "./ci-pool.js";
import { callerCwd } from "./caller-cwd.js";
import { classifyError, ExitCode, UsageError } from "./errors.js";
import {
  ciJunit,
  ciMarkdown,
  formatCiReport,
  type CiSkipped,
  type CiTotals,
  type Verdict,
} from "./everyday-format.js";
import {
  appName,
  chooseApp,
  pickTest,
  readProjectConfig,
  resolveDevice,
  scenarioTests,
  type EverydayInvoke,
} from "./everyday-names.js";
import type { OperationInvoker } from "./invoke.js";
import { readVerdict } from "./outcome-runner.js";
import { waitForOutcome } from "./outcome-wait.js";
import type { CliOutput } from "./output.js";
import { testReadiness } from "./test-discovery.js";

export type CiOptions = PoolOptions & {
  app?: string;
  tests: string[];
  device?: string;
  output?: string;
  junit?: string;
  confirmRisk?: true;
};

/** How many Tests may be in flight at once. Mirroring the default browser
 * host ceiling keeps a cancellation small: unpulled Tests never start, and
 * the server already queues any overflow behind its own target lanes. */
export const CI_START_CONCURRENCY = 8;

export type CiReport = {
  schemaVersion: 1;
  kind: "relay-ci";
  app: { id: string; name: string };
  device?: string;
  totals: CiTotals;
  investigations: CiInvestigation[];
  repairs?: RepairReport;
  repairVerification?: RepairVerification;
  sourceRevision?: RunTestOutcomeIntent["sourceRevision"];
  shard?: PoolOptions["shard"];
  verdicts: Verdict[];
  skipped: CiSkipped[];
};

/**
 * Which Tests to run. Named Tests (--test) always run; otherwise every ready
 * Test runs and the rest are listed as skipped. A future `--file`/folder of
 * YAML Tests would apply them first and feed their ids through here.
 */
export function selectCiTests(
  app: AppMap,
  wanted: readonly string[],
): { tests: AppMapScenarioTest[]; skipped: CiSkipped[] } {
  if (wanted.length) {
    const tests = wanted.map((name) => pickTest(app, name));
    return { tests: [...new Map(tests.map((test) => [test.id, test])).values()], skipped: [] };
  }
  const tests: AppMapScenarioTest[] = [];
  const skipped: CiSkipped[] = [];
  for (const test of scenarioTests(app).sort((a, b) => a.name.localeCompare(b.name))) {
    const readiness = testReadiness(app, test);
    if (readiness.ready) tests.push(test);
    else
      skipped.push({
        testId: test.id,
        name: test.name,
        reason: readiness.reason ?? readiness.label,
      });
  }
  return { tests, skipped };
}

function verdictWithoutRun(test: AppMapScenarioTest, snapshot: WorkflowSnapshot): Verdict {
  const problem = snapshot.problems[0];
  return {
    runId: "",
    title: test.name,
    status: snapshot.phase === "cancelled" ? "cancelled" : "blocked",
    summary: problem?.title ?? snapshot.progress.label,
    ...(problem?.detail ? { reason: problem.detail } : {}),
    steps: [],
  };
}

export function ciTotals(verdicts: readonly Verdict[], skipped: number): CiTotals {
  const count = (status: Verdict["status"]) =>
    verdicts.filter((verdict) => verdict.status === status).length;
  return {
    total: verdicts.length + skipped,
    passed: count("passed"),
    failed: count("failed"),
    blocked: count("blocked") + count("running"),
    cancelled: count("cancelled"),
    skipped,
    ...(verdicts.some((v) => (v.review?.pending ?? 0) > 0)
      ? { pendingReview: verdicts.reduce((sum, v) => sum + (v.review?.pending ?? 0), 0) }
      : {}),
  };
}

export function ciExitCode(totals: CiTotals, interrupted: boolean): ExitCode {
  if (interrupted) return ExitCode.cancellation;
  if (totals.failed > 0) return ExitCode.testFailed;
  if (totals.blocked > 0 || totals.cancelled > 0) return ExitCode.blocked;
  if (totals.pendingReview) return ExitCode.verificationIncomplete;
  return totals.passed > 0 ? ExitCode.success : ExitCode.blocked;
}

type CiRequest = Pick<RunTestOutcomeIntent, "startup" | "sourceRevision" | "revision"> & {
  appMapId: string;
  testId: string;
  targetId?: string;
  confirmRisk?: true;
};

export async function runCiCommand(input: {
  options: CiOptions;
  client: OperationInvoker;
  invoke: EverydayInvoke;
  actorId: string;
  env: Record<string, string | undefined>;
  output: CliOutput;
  human: boolean;
  signal: AbortSignal;
  pollIntervalMs: number;
  /** Start one Test and wait for it to settle. Tests replace the workflow façade. */
  runTest?: (input: CiRequest) => Promise<WorkflowSnapshot>;
}): Promise<{ report: CiReport; exitCode: ExitCode; text: string }> {
  const { options, invoke, output, signal } = input;
  const config = readProjectConfig(input.env);
  const app = await chooseApp(invoke, options.app, config);
  const verification = options.verifyRepair
    ? await prepareRepairVerification(invoke, app, options.verifyRepair)
    : undefined;
  const suite = verification
    ? { tests: [verification.test], skipped: [] }
    : selectCiTests(app, options.tests);
  if (options.shard && options.shard.count > suite.tests.length) {
    throw new UsageError(
      "Use at most one shard per ready Test (" + suite.tests.length + " ready).",
    );
  }
  const tests = shardSuite(suite.tests, options.shard);
  const skipped = shardSuite(suite.skipped, options.shard);
  const deviceName = options.device ?? config.device;
  const browserStartUrl = config.url ?? tests.find((test) => test.startUrl)?.startUrl;
  const targetId = deviceName
    ? await resolveDevice(invoke, deviceName, {
        ...(browserStartUrl ? { browserStartUrl } : {}),
      })
    : undefined;
  const runTest =
    input.runTest ??
    (async (request: CiRequest) => {
      const jobs = createRelayOutcomeJobs(
        {
          invoke: (id, payload) => invoke(id, payload as Record<string, unknown>),
          events: (onEvent, eventOptions) => input.client.events(onEvent, eventOptions),
        },
        { actorId: input.actorId },
      );
      const started = await jobs.run({ kind: "run-test", ...request });
      return waitForOutcome(
        jobs,
        started,
        signal,
        output,
        "outcome.run-test",
        input.pollIntervalMs,
      );
    });
  if (!tests.length) {
    output.heartbeat(`No ready Tests in ${appName(app)}. Run 'relay tests ${app.id}' to see why.`);
  }
  // Tests pipeline through a bounded pool in suite order. Verdicts are
  // assembled by index afterwards, so parallel execution never reorders the
  // report, and a cancellation still leaves unpulled Tests unstarted.
  const settled: { testId: string; verdict: Verdict; repeat?: Verdict }[] = [];
  let interrupted = false;
  let cursor = 0;
  let verificationSnapshot: WorkflowSnapshot | undefined;
  const attempt = async (test: AppMapScenarioTest): Promise<Verdict> => {
    try {
      const result = await runTest({
        appMapId: app.id,
        testId: test.id,
        ...(options.cold ? { startup: { mode: "cold" as const } } : {}),
        ...(options.sourceRevision ? { sourceRevision: options.sourceRevision } : {}),
        ...(options.reproduceFailures || verification ? { revision: { exact: app.revision } } : {}),
        ...(targetId ? { targetId } : {}),
        ...(options.confirmRisk ? { confirmRisk: true } : {}),
      });
      if (verification) verificationSnapshot = result;
      const verdict = await readVerdict(input.client, result, signal);
      if (!verdict || verdict.status === "running") return verdictWithoutRun(test, result);
      return {
        ...verdict,
        title: verdict.title || test.name,
        review: { pending: (result.kind === "run-test" ? result.review?.pending : undefined) ?? 0 },
      };
    } catch (error) {
      const classified = classifyError(error);
      if (classified.exitCode === ExitCode.cancellation || signal.aborted) {
        interrupted = true;
        return { runId: "", title: test.name, status: "cancelled", summary: "Stopped", steps: [] };
      }
      return {
        runId: "",
        title: test.name,
        status: "blocked",
        summary: "Relay could not run this Test",
        reason: classified.message,
        steps: [],
      };
    }
  };
  const worker = async (): Promise<void> => {
    while (!interrupted && !signal.aborted) {
      const index = cursor++;
      if (index >= tests.length) return;
      const test = tests[index]!;
      output.heartbeat(`[${index + 1}/${tests.length}] ${test.name}`);
      const verdict = await attempt(test);
      settled[index] = { testId: test.id, verdict };
      if (options.reproduceFailures && !interrupted && !signal.aborted && canReproduce(verdict)) {
        output.heartbeat("Rechecking " + test.name);
        settled[index].repeat = await attempt(test);
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(options.workers ?? CI_START_CONCURRENCY, tests.length) }, () =>
      worker(),
    ),
  );
  const first = settled[0]?.verdict;
  const repairVerification = verification
    ? await verifyRepairRun(invoke, verification, verificationSnapshot, first)
    : undefined;
  // A passing run alone cannot establish the approved repair. Keep missing
  // proof red in the table and JUnit too, preserving the distinct review gate.
  if (
    repairVerification?.status === "incomplete" &&
    first?.status === "passed" &&
    !first.review?.pending
  ) {
    first.status = "blocked";
    first.summary = "Repair verification incomplete";
    first.reason = repairVerification.reason;
  }
  const verdicts = settled.map(({ verdict }) => verdict);
  const investigations = investigateSuite(app.id, settled);
  const repairs =
    options.proposeRepairs && !interrupted
      ? await proposeCiRepairs(invoke, app, investigations, signal)
      : undefined;
  const findings =
    formatInvestigations(investigations) +
    formatRepairs(repairs, app.id) +
    formatRepairVerification(repairVerification);
  const totals = ciTotals(verdicts, skipped.length);
  const report: CiReport = {
    schemaVersion: 1,
    kind: "relay-ci",
    app: { id: app.id, name: appName(app) },
    ...(targetId ? { device: targetId } : {}),
    totals,
    investigations,
    ...(repairs ? { repairs } : {}),
    ...(repairVerification ? { repairVerification } : {}),
    ...(options.sourceRevision ? { sourceRevision: options.sourceRevision } : {}),
    ...(options.shard ? { shard: options.shard } : {}),
    verdicts,
    skipped,
  };
  const cwd = callerCwd(input.env);
  if (options.output)
    await writeReport(resolve(cwd, options.output), `${JSON.stringify(report, null, 2)}\n`);
  if (options.junit) {
    await writeReport(
      resolve(cwd, options.junit),
      ciJunit({ app: appName(app), verdicts, skipped, totals }),
    );
  }
  // Inside GitHub Actions, the verdicts also land on the job's summary page.
  const summaryPath = input.env.GITHUB_STEP_SUMMARY;
  if (summaryPath) {
    const { appendFile } = await import("node:fs/promises");
    await appendFile(
      summaryPath,
      ciMarkdown({ app: appName(app), verdicts, skipped, totals }) + findings,
    ).catch(() => undefined);
  }
  return {
    report,
    exitCode: ciExitCode(totals, interrupted || signal.aborted),
    text: formatCiReport({ app: appName(app), verdicts, skipped, totals }) + findings,
  };
}

export async function writeReport(path: string, contents: string): Promise<void> {
  try {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  } catch (error) {
    throw new UsageError(`Could not write ${path}: ${(error as Error).message}`);
  }
}
