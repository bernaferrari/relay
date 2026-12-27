/**
 * The everyday verbs: `relay new`, `relay ci`, `relay apps`, `relay tests`,
 * `relay runs`, `relay devices`, and `relay --version`. They take names, read
 * relay.json defaults, and print tables for people and envelopes for machines.
 */
import { summarizeTargetOperationResult } from "@relay/protocol";
import { tokenize, type ParsedTokens } from "./cli-argv.js";
import { agentHost, setupAgent } from "./agent-setup.js";
import { parsePoolOptions } from "./ci-pool.js";
import { runCiCommand } from "./ci-command.js";
import { parseCli } from "./config.js";
import { classifyError, ExitCode, UsageError } from "./errors.js";
import { age, formatListResult, table } from "./everyday-format.js";
import {
  appName,
  chooseApp,
  listApps,
  readProjectConfig,
  scenarioTests,
  shellWord,
  type EverydayInvoke,
  type ProjectConfig,
} from "./everyday-names.js";
import { renderEverydayHelp } from "./everyday-help.js";
import { runGaps, formatGaps } from "./gaps-command.js";
import { runFixCommand } from "./fix-command.js";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { formatInitResult, runInitCommand, yamlFor } from "./init-command.js";
import { invokeOperation, type ClientFactory } from "./invoke.js";
import type { LocalServerResult } from "./local-server.js";
import { cliPackageVersion } from "./outcome-runner.js";
import { CliOutput, type OutputStreams } from "./output.js";
import { protocolOperationInput } from "./protocol-input.js";
import { testReadiness } from "./test-discovery.js";
import { callerCwd } from "./caller-cwd.js";
import { applyTestFiles, isPath, type AppliedTestFile } from "./test-files.js";
import { exportPortableTest } from "./portable-test.js";

export type EverydayDependencies = {
  streams: OutputStreams;
  env: Record<string, string | undefined>;
  createClient: ClientFactory;
  ensureServer: (serverUrl: string) => Promise<LocalServerResult>;
  pollIntervalMs: number;
  registerSignalHandlers: boolean;
};

type Verb =
  | "version"
  | "init"
  | "apps"
  | "tests"
  | "gaps"
  | "runs"
  | "devices"
  | "new"
  | "ci"
  | "apply"
  | "show"
  | "fix";

/** Positionals after the verb word, e.g. `new <goal>` → [<goal>]. */
function everydayVerb(tokens: ParsedTokens): { verb: Verb; args: string[] } | undefined {
  const [first] = tokens.positionals;
  if (!first) return tokens.switches.has("--version") ? { verb: "version", args: [] } : undefined;
  if (first === "version") return { verb: "version", args: tokens.positionals.slice(1) };
  if (
    [
      "init",
      "apps",
      "tests",
      "gaps",
      "runs",
      "devices",
      "new",
      "ci",
      "apply",
      "show",
      "fix",
    ].includes(first)
  ) {
    return { verb: first as Verb, args: tokens.positionals.slice(1) };
  }
  return undefined;
}

const connectionFlags = [
  "--server",
  "--organization",
  "--project",
  "--credential-source",
  "--actor",
  "--timeout",
] as const;
const verbFlags: Record<Verb, readonly string[]> = {
  version: [],
  init: ["--url", "--expect", "--agent"],
  apps: [],
  tests: ["--app"],
  gaps: ["--app", "--base", "--out"],
  runs: ["--app"],
  devices: [],
  new: ["--url", "--app", "--name", "--file"],
  ci: [
    "--app",
    "--test",
    "--device",
    "--output",
    "--junit",
    "--shard",
    "--verify-repair",
    "--workers",
    "--commit",
    "--build-id",
  ],
  apply: [],
  show: ["--app", "--url"],
  fix: [],
};

function assertFlags(verb: Verb, tokens: ParsedTokens): void {
  if (verb === "ci") parsePoolOptions(tokens);
  if (verb === "show" && tokens.values.has("--url") && !tokens.switches.has("--portable"))
    throw new UsageError("Use --url with relay show --portable.");
  const allowed = new Set<string>([...connectionFlags, ...verbFlags[verb]]);
  for (const flag of tokens.values.keys()) {
    if (!allowed.has(flag)) throw new UsageError(`${flag} is not an option of relay ${verb}`);
  }
  const switches = new Set([
    "--json",
    "--ndjson",
    "--quiet",
    "--version",
    "--wait",
    ...(verb === "devices" ? ["--all"] : []),
    ...(verb === "show" ? ["--portable"] : []),
    ...(verb === "init" ? ["--force", "--verify", "--confirm"] : []),
    ...(verb === "ci" ? ["--confirm", "--reproduce-failures", "--cold", "--propose-repairs"] : []),
  ]);
  for (const flag of tokens.switches) {
    if (!switches.has(flag)) throw new UsageError(`${flag} is not an option of relay ${verb}`);
  }
}

/** Checks an everyday command line (verb and flags) without running it;
 * undefined means the line is not an everyday command. */
export function parseEverydayCommand(
  argv: readonly string[],
): { verb: Verb; args: string[] } | undefined {
  const tokens = tokenize(argv);
  const selected = everydayVerb(tokens);
  if (selected) assertFlags(selected.verb, tokens);
  return selected;
}

function globalConfig(
  argv: readonly string[],
  tokens: ParsedTokens,
  env: Record<string, string | undefined>,
) {
  const passthrough: string[] = [];
  for (const flag of connectionFlags) {
    const value = tokens.values.get(flag);
    if (value !== undefined) passthrough.push(flag, value);
  }
  for (const flag of ["--json", "--ndjson", "--quiet"])
    if (argv.includes(flag)) passthrough.push(flag);
  return parseCli(["help", ...passthrough], env).config;
}

function onlyArgument(verb: Verb, args: readonly string[], name: string): string | undefined {
  if (args.length > 1) {
    throw new UsageError(`relay ${verb} takes at most one ${name}; quote names with spaces`);
  }
  return args[0];
}

/** Builds the test.create-from-goal request. A future `--file <test.yaml>`
 * branch would return a `test.apply-yaml` request from here instead. */
export function newTestRequest(
  args: readonly string[],
  tokens: ParsedTokens,
  config: ProjectConfig,
): { operationId: "test.create-from-goal"; input: Record<string, unknown> } {
  const goal = args.join(" ").trim();
  if (!goal) {
    throw new UsageError(
      'Expected: relay new "<what should work>" [--url <website>] [--app <name>]',
    );
  }
  const url = tokens.values.get("--url") ?? config.url;
  const app = tokens.values.get("--app") ?? config.app;
  const name = tokens.values.get("--name");
  return {
    operationId: "test.create-from-goal",
    input: { goal, ...(url ? { url } : {}), ...(app ? { app } : {}), ...(name ? { name } : {}) },
  };
}

function formatApplied(applied: readonly AppliedTestFile[]): string {
  return [
    table(
      ["FILE", "TEST", "APP", "", "KEPT RECORDED"],
      applied.map((item) => [
        item.file,
        item.name,
        item.appId,
        item.created ? "created" : "updated",
        item.keptRecorded,
      ]),
    ),
    "",
    applied.length === 1
      ? `Run it:   relay run ${shellWord(applied[0]!.name)} --app ${shellWord(applied[0]!.appId)}`
      : `Run them: relay ci <folder>`,
  ].join("\n");
}

function formatNewTest(result: Record<string, unknown>): string {
  const steps = Array.isArray(result.steps)
    ? (result.steps as { kind?: string; text?: string }[])
    : [];
  const name = String(result.name ?? result.testId);
  const appId = String(result.appId);
  return [
    `Saved “${name}” in ${appId}${result.createdApp ? " (new app)" : ""}`,
    "",
    ...steps.map(
      (step, index) => `  ${index + 1}. ${(step.kind ?? "action").padEnd(6)}  ${step.text ?? ""}`,
    ),
    "",
    `Run it:   relay run ${shellWord(name)} --app ${shellWord(appId)}`,
    `Edit it:  open the Test in the Relay app, or record it to make it exact.`,
  ].join("\n");
}

export async function runEverydayCommand(
  argv: readonly string[],
  deps: EverydayDependencies,
): Promise<number | undefined> {
  let tokens: ParsedTokens;
  try {
    tokens = tokenize(argv);
  } catch {
    return undefined; // the main parser reports option errors consistently
  }
  const selected = everydayVerb(tokens);
  if (!selected) return undefined;
  const { verb, args } = selected;
  const json = argv.includes("--json") || argv.includes("--ndjson");
  let output = new CliOutput(json ? "json" : "human", argv.includes("--quiet"), deps.streams);
  const operationId = `local.${verb}`;
  if (tokens.switches.has("--help") || tokens.switches.has("-h")) {
    deps.streams.stdout.write(renderEverydayHelp(verb));
    return ExitCode.success;
  }
  const abort = new AbortController();
  const cancel = () => abort.abort();
  if (deps.registerSignalHandlers) {
    process.once("SIGINT", cancel);
    process.once("SIGTERM", cancel);
  }
  try {
    assertFlags(verb, tokens);
    const config = globalConfig(argv, tokens, deps.env);
    output = new CliOutput(config.output, config.quiet, deps.streams);
    if (verb === "version") {
      if (args.length) throw new UsageError("Expected: relay --version");
      const version = cliPackageVersion();
      if (json) output.result(operationId, { cliVersion: version });
      else deps.streams.stdout.write(`relay ${version}\n`);
      return ExitCode.success;
    }
    let setup:
      | {
          agent: Awaited<ReturnType<typeof setupAgent>>;
          project: Awaited<ReturnType<typeof runInitCommand>>;
        }
      | undefined;
    if (verb === "init") {
      if (args.length)
        throw new UsageError('Use relay init [--url <url>] [--expect "text"] [--force]');
      const selectedHost = tokens.values.get("--agent");
      const host = selectedHost ? agentHost(selectedHost) : undefined;
      const verify = tokens.switches.has("--verify");
      if ((verify && !host) || (tokens.switches.has("--confirm") && !verify))
        throw new UsageError("Use relay init --agent <host> --verify [--confirm]");
      const explicitUrl = tokens.values.get("--url");
      const result = await runInitCommand({
        cwd: callerCwd(deps.env),
        ...(explicitUrl ? { url: explicitUrl } : {}),
        expect: tokens.values.get("--expect"),
        force: tokens.switches.has("--force"),
        env: deps.env,
      });
      if (host) {
        const agent = await setupAgent(
          callerCwd(deps.env),
          host,
          config.connection,
          tokens.values.get("--credential-source") ?? deps.env.RELAY_CREDENTIAL_SOURCE,
          Boolean(result.mobilePath),
        );
        result.nextSteps = result.nextSteps.filter(
          (step) => !step.startsWith("Connect a coding agent"),
        );
        if (result.scaffold?.mode !== "local" && agent.modelConfigured !== null) {
          result.needsModelKey = !agent.modelConfigured;
          result.nextSteps = result.nextSteps.filter((step) => !step.startsWith("Set a model key"));
          if (result.needsModelKey && result.scaffold)
            result.nextSteps.unshift(
              "Configure a model in Relay Settings for the starter check, or use relay guide record for model-free tests.",
            );
        }
        const status = agent.connectorReady ? "READY" : "NOT READY";
        if (verify && agent.connectorReady && result.scaffold) {
          if (
            result.scaffold.mode !== "local" &&
            agent.modelConfigured === false &&
            (await readFile(resolve(callerCwd(deps.env), result.scaffold.testPath), "utf8")) ===
              yamlFor(result.scaffold.url)
          ) {
            const next =
              "Configure a model in Relay Settings and retry --verify, or record a model-free test using relay guide record.";
            output.result(
              operationId,
              { ...result, nextSteps: [next], agent, verification: { status: "blocked", next } },
              false,
              [agent.file, agent.skill, "Connector READY. Starter test blocked.", next].join("\n"),
            );
            return ExitCode.blocked;
          }
          setup = { agent, project: result };
          if (!json)
            deps.streams.stdout.write(
              [agent.file, agent.skill, status, "Running the browser smoke test…", ""].join("\n"),
            );
        } else {
          if (verify && !result.scaffold)
            throw new UsageError(
              "Verification requires a website. Pass --url or use relay guide record for mobile.",
            );
          output.result(
            operationId,
            { ...result, agent },
            agent.connectorReady,
            [formatInitResult(result), agent.file, agent.skill, status, agent.next].join("\n"),
          );
          return agent.connectorReady ? ExitCode.success : ExitCode.connection;
        }
      } else {
        output.result(operationId, result, true, formatInitResult(result));
        return ExitCode.success;
      }
    }
    if (config.ensureLocalServer) await deps.ensureServer(config.connection.url);
    const client = deps.createClient(config);
    const invoke: EverydayInvoke = (id, input) =>
      invokeOperation(client, id, protocolOperationInput(id, input), abort.signal);
    const project = readProjectConfig(deps.env);
    if (verb === "apps") {
      if (args.length) throw new UsageError("Expected: relay apps");
      const apps = (await listApps(invoke)).map((map) => ({
        id: map.id,
        name: appName(map),
        testCount: scenarioTests(map).length,
        updatedAt: map.updatedAt,
      }));
      output.result(operationId, { appMaps: apps }, true, formatListResult({ appMaps: apps }));
      return ExitCode.success;
    }
    if (verb === "gaps") {
      const wanted = onlyArgument(verb, args, "app") ?? tokens.values.get("--app");
      const app = await chooseApp(invoke, wanted, project);
      const plan = await runGaps(app, invoke, callerCwd(deps.env), tokens.values);
      output.result(operationId, plan, true, formatGaps(plan));
      return ExitCode.success;
    }
    if (verb === "tests") {
      const wanted = onlyArgument(verb, args, "app") ?? tokens.values.get("--app");
      const app = await chooseApp(invoke, wanted, project);
      const tests = scenarioTests(app)
        .sort((a, b) => a.name.localeCompare(b.name))
        .map((test) => {
          const readiness = testReadiness(app, test);
          return {
            id: test.id,
            name: test.name,
            status: readiness.label,
            ready: readiness.ready,
            ...(readiness.reason ? { reason: readiness.reason } : {}),
            steps: test.steps.length,
            updatedAt: test.updatedAt,
          };
        });
      const text = tests.length
        ? [
            table(
              ["NAME", "STATUS", "STEPS", "UPDATED", "ID"],
              tests.map((test) => [
                test.name,
                test.status,
                test.steps,
                age(test.updatedAt),
                test.id,
              ]),
            ),
            "",
            `Run one: relay run "<name>" --app ${shellWord(app.id)}    Run all ready: relay ci ${shellWord(app.id)}`,
          ].join("\n")
        : `No Tests in ${appName(app)} yet. Create one with: relay new "<what should work>" --app ${shellWord(app.id)}`;
      output.result(operationId, { app: { id: app.id, name: appName(app) }, tests }, true, text);
      return ExitCode.success;
    }
    if (verb === "runs") {
      const wanted = onlyArgument(verb, args, "app") ?? tokens.values.get("--app");
      const app = wanted ? await chooseApp(invoke, wanted, project) : undefined;
      const result = await invoke("run.list", { limit: 20, ...(app ? { appMapId: app.id } : {}) });
      output.result(operationId, result, true, formatListResult(result));
      return ExitCode.success;
    }
    if (verb === "devices") {
      if (args.length) throw new UsageError("Expected: relay devices [--all]");
      const result = await invoke("target.devices.list", {});
      const listed = tokens.switches.has("--all")
        ? result
        : summarizeTargetOperationResult("target.devices.list", result);
      output.result(operationId, listed, true, formatListResult(listed));
      return ExitCode.success;
    }
    const cwd = callerCwd(deps.env);
    if (verb === "apply" || (verb === "new" && tokens.values.get("--file"))) {
      const path =
        verb === "apply" ? onlyArgument(verb, args, "file or folder") : tokens.values.get("--file");
      if (!path) throw new UsageError("Expected: relay apply <test.yaml | folder>");
      output.heartbeat("Saving test files…");
      const applied = await applyTestFiles(invoke, cwd, path);
      output.result(operationId, { applied }, true, formatApplied(applied));
      return ExitCode.success;
    }
    if (verb === "show") {
      const test = onlyArgument(verb, args, "test");
      if (!test) throw new UsageError('Expected: relay show "<test name>" [--app <name>]');
      const app = tokens.values.get("--app") ?? project.app;
      const result = tokens.switches.has("--portable")
        ? await exportPortableTest(invoke, test, app, tokens.values.get("--url"))
        : ((await invoke("test.yaml.get", { testId: test, ...(app ? { app } : {}) })) as {
            yaml: string;
          });
      output.result(operationId, result, true, result.yaml.trimEnd());
      return ExitCode.success;
    }
    if (verb === "fix") {
      if (!args.length || args.length > 2) {
        throw new UsageError("Expected: relay fix <runId> [<step>]");
      }
      const handoff = await runFixCommand({
        runId: args[0]!,
        ...(args[1] !== undefined ? { stepRef: args[1] } : {}),
        invoke,
      });
      output.result(operationId, handoff, true, handoff.prompt);
      return ExitCode.success;
    }
    if (verb === "new") {
      const request = newTestRequest(args, tokens, project);
      output.heartbeat("Writing the Test…");
      const result = (await invoke(request.operationId, request.input)) as Record<string, unknown>;
      output.result(operationId, result, true, formatNewTest(result));
      return ExitCode.success;
    }
    let tests = (tokens.values.get("--test") ?? "").split("\u0000").filter(Boolean);
    let app =
      setup?.project.scaffold?.testPath ??
      onlyArgument(verb, args, "app") ??
      tokens.values.get("--app");
    // `relay ci relay/tests`: save the files, then run exactly those Tests.
    if (app && (await isPath(cwd, app))) {
      if (tokens.values.has("--verify-repair"))
        throw new UsageError(
          "--verify-repair needs a saved App. Applying files would change the reviewed revision.",
        );
      output.heartbeat("Saving test files…");
      const applied = await applyTestFiles(invoke, cwd, app);
      const apps = [...new Set(applied.map((item) => item.appId))];
      if (apps.length > 1)
        throw new UsageError(
          `The test files belong to ${apps.length} apps (${apps.join(", ")}); run relay ci once per app folder.`,
        );
      app = apps[0];
      tests = applied.map((item) => item.testId);
    }
    const device = setup ? "browser" : tokens.values.get("--device");
    const outputPath = tokens.values.get("--output");
    const junit = tokens.values.get("--junit");
    const ci = await runCiCommand({
      options: {
        ...parsePoolOptions(tokens),
        tests,
        ...(app ? { app } : {}),
        ...(device ? { device } : {}),
        ...(outputPath ? { output: outputPath } : {}),
        ...(junit ? { junit } : {}),
        ...(tokens.switches.has("--confirm") ? { confirmRisk: true as const } : {}),
      },
      client,
      invoke,
      actorId: config.connection.actorId,
      env: deps.env,
      output,
      human: config.output === "human",
      signal: abort.signal,
      pollIntervalMs: deps.pollIntervalMs,
    });
    if (
      setup?.project.scaffold?.mode === "local" &&
      ci.report.totals.passed + ci.report.totals.failed > 0
    ) {
      // A browser verdict supersedes the quick URL probe and first-run instructions.
      setup.project.nextSteps = [setup.agent.next];
    }
    output.result(
      operationId,
      setup ? { ...setup, verification: ci.report } : ci.report,
      ci.exitCode === ExitCode.success,
      ci.text,
    );
    return ci.exitCode;
  } catch (error) {
    const classified = classifyError(error);
    output.error(classified, operationId);
    return classified.exitCode;
  } finally {
    if (deps.registerSignalHandlers) {
      process.off("SIGINT", cancel);
      process.off("SIGTERM", cancel);
    }
  }
}
