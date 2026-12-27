import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm, stat } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadRedactionPolicy, runsRoot } from "@relay/core";
import { parseSourceRevision } from "@relay/protocol";
import { writeReport } from "./ci-command.js";
import { formatInvestigations } from "./ci-investigations.js";
import { ciJunit } from "./everyday-format.js";
import { exportPlaywrightEvidence } from "./playwright-evidence.js";
import { playwrightCiReport } from "./playwright-ci.js";
import { callerCwd } from "./caller-cwd.js";
import { tokenize } from "./cli-argv.js";
import { CliError, ExitCode, UsageError } from "./errors.js";
import { renderHelp } from "./help.js";
import { CliOutput, type OutputStreams } from "./output.js";
import { importPlaywrightResults } from "./playwright-import.js";

type Environment = Record<string, string | undefined>;

function runnerFor(cwd: string) {
  const local = createRequire(join(cwd, "package.json"));
  for (const name of ["@playwright/test", "playwright"]) {
    try {
      const cli = join(dirname(local.resolve(name + "/package.json")), "cli.js");
      if (existsSync(cli)) return cli;
    } catch {
      // Try the other supported Playwright package. Never download or install a runner.
    }
  }
  throw new UsageError(
    `No installed Playwright runner in ${cwd}. Install the project's dependencies first.`,
  );
}

function revision(sha?: string, buildId?: string) {
  if (!sha && !buildId) return;
  try {
    return parseSourceRevision({ vcs: "git", sha, buildId });
  } catch {
    throw new UsageError(
      "Expected --commit or CI commit to be a 7-40 character lowercase git SHA and optional --build-id to be nonempty",
    );
  }
}

async function runSuite(input: {
  cli: string;
  args: string[];
  cwd: string;
  env: Environment;
  streams: OutputStreams;
  quiet: boolean;
}) {
  const child = spawn(process.execPath, [input.cli, "test", ...input.args], {
    cwd: input.cwd,
    env: input.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  // Keep Relay stdout machine-readable even if the project uses a console reporter.
  if (!input.quiet) {
    child.stdout.pipe(input.streams.stderr, { end: false });
    child.stderr.pipe(input.streams.stderr, { end: false });
  } else {
    child.stdout.resume();
    child.stderr.resume();
  }
  const cancel = (signal: NodeJS.Signals) => child.kill(signal);
  process.once("SIGINT", cancel);
  process.once("SIGTERM", cancel);
  try {
    return await new Promise<number>((done, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        if (signal || code === 130)
          return reject(new CliError("Playwright interrupted", ExitCode.cancellation));
        done(code ?? 1);
      });
    });
  } finally {
    process.off("SIGINT", cancel);
    process.off("SIGTERM", cancel);
  }
}

/** Local-only like proof report. The caller explicitly runs trusted repository code. */
export async function runPlaywrightCommand(
  argv: readonly string[],
  streams: OutputStreams,
  env: Environment,
) {
  const separator = argv.indexOf("--");
  const { positionals, values, switches } = tokenize(
    separator < 0 ? argv : argv.slice(0, separator),
  );
  if (switches.has("-h") || switches.has("--help") || positionals[1] === "help") {
    streams.stdout.write(renderHelp("playwright"));
    return ExitCode.success;
  }
  if (
    positionals[1] !== "run" ||
    positionals.length > 3 ||
    [...values.keys()].some(
      (key) =>
        ![
          "--project",
          "--commit",
          "--name",
          "--build-id",
          "--output",
          "--junit",
          "--export",
        ].includes(key),
    ) ||
    [...switches].some(
      (key) => !["--json", "--ndjson", "--quiet", "--reproduce-failures"].includes(key),
    ) ||
    (switches.has("--json") && switches.has("--ndjson"))
  )
    throw new UsageError(
      "Expected relay playwright run [directory] [--json] [-- Playwright options]",
    );
  const args = separator < 0 ? [] : argv.slice(separator + 1);
  if (
    args.some((arg) =>
      /^(?:--(?:help|list|ui|ui-host|ui-port|debug|watch|version)|-h)(?:=|$)/u.test(arg),
    )
  )
    throw new UsageError(
      "Relay needs a completed test run. Run interactive or discovery commands in Playwright directly.",
    );
  if (env.PW_TEST_REPORTER)
    throw new UsageError(
      "PW_TEST_REPORTER is already in use. Configure that reporter in playwright.config instead.",
    );
  const reproduce = switches.has("--reproduce-failures");
  if (reproduce && args.some((arg) => /^--retries(?:=|$)/u.test(arg)))
    throw new UsageError("Choose either --reproduce-failures or Playwright --retries.");
  if (reproduce) args.unshift("--retries=1");
  const caller = callerCwd(env);
  const output = values.get("--output");
  const junit = values.get("--junit");
  if (output && junit && resolve(caller, output) === resolve(caller, junit))
    throw new UsageError("--output and --junit need distinct file paths.");
  const cwd = resolve(caller, positionals[2] ?? ".");
  if (!(await stat(cwd).catch(() => undefined))?.isDirectory())
    throw new UsageError(`No Playwright project directory at ${cwd}`);
  const cli = runnerFor(cwd);
  const suite = values.get("--name")?.trim() || (await realpath(cwd));
  const sourceRevision = revision(
    values.get("--commit") ?? env.GITHUB_SHA ?? env.CI_COMMIT_SHA,
    values.get("--build-id"),
  );
  const policy = await loadRedactionPolicy();
  const directory = await mkdtemp(join(tmpdir(), "relay-playwright-"));
  const quiet = switches.has("--quiet");
  const mode = switches.has("--json") ? "json" : switches.has("--ndjson") ? "ndjson" : "human";
  const reporter = fileURLToPath(
    new URL(
      import.meta.url.endsWith(".ts") ? "./playwright-reporter.ts" : "./playwright-reporter.js",
      import.meta.url,
    ),
  );
  try {
    const code = await runSuite({
      cli,
      cwd,
      args,
      streams,
      quiet,
      // Playwright appends this reporter after the configured reporters.
      env: {
        ...env,
        PW_TEST_REPORTER: reporter,
        RELAY_PLAYWRIGHT_REPORT_DIR: directory,
        RELAY_PLAYWRIGHT_PRIVATE: policy.enabled ? "1" : "0",
      },
    });
    const root = resolve(
      env.RELAY_RUNS_DIR?.trim() ||
        (env.RELAY_STATE_DIR?.trim() ? join(env.RELAY_STATE_DIR.trim(), "runs") : runsRoot()),
    );
    const imported = await importPlaywrightResults({
      directory,
      suite,
      root,
      projectId: values.get("--project") ?? env.RELAY_PROJECT_ID?.trim() ?? "default",
      ownerId: env.RELAY_ACTOR_ID?.trim() || "human:local-cli",
      sourceRevision,
    });
    const { report, exitCode } = playwrightCiReport(imported, {
      code,
      reproduce,
      sourceRevision,
      name: values.get("--name")?.trim(),
    });
    if (output) await writeReport(resolve(caller, output), JSON.stringify(report, null, 2) + "\n");
    if (junit)
      await writeReport(resolve(caller, junit), ciJunit({ ...report, app: report.app.name }));
    const destination = values.get("--export");
    if (destination) await exportPlaywrightEvidence(root, resolve(caller, destination), imported);
    const { executionId, status, errors, runs } = imported;
    const result = {
      executionId,
      status,
      errors,
      runs,
      totals: report.totals,
      investigations: report.investigations,
      sourceRevision,
    };
    if (!quiet || mode !== "human") {
      const gate = new Map(report.verdicts.map((verdict) => [verdict.runId, verdict.status]));
      const summary = [
        `Imported ${result.runs.length} Playwright tests into Relay.`,
        ...result.runs.map((run) => {
          const status = gate.get(run.id) ?? "skipped";
          const note = run.outcome === "flaky" ? " · passed on retry" : "";
          return `  ${status}${note} · ${run.title} · ${run.id}`;
        }),
        ...result.errors,
        ...report.verdicts.filter((v) => !v.runId).map((v) => v.summary),
        formatInvestigations(report.investigations),
        ...(reproduce &&
        report.investigations.some((group) =>
          group.cases.some((entry) => entry.repeat?.outcome === "passed"),
        )
          ? ["The original failure still counts if a retry passed."]
          : []),
      ].join("\n");
      new CliOutput(mode, quiet, streams).result(
        "local.playwright.run",
        { ...result, exitCode },
        exitCode === 0,
        summary,
      );
    }
    return exitCode;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
