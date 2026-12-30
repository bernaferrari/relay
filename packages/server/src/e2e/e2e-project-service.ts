import { createHash, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile, readdir, realpath, rm, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  atomicJson,
  readQuarantine,
  importRequirements,
  importFinishedRun,
  recoverImportedRun,
  runE2EProject,
  discoverE2EProject,
  pinnedE2EProject,
} from "@relay/e2e";
import type { ImportOptions } from "@relay/e2e";
import { findWorkspaceRoot, runsRoot, KeyedSerialQueue } from "@relay/core";
import { type E2EProject, type MacTest } from "@relay/protocol";
import { createMacTestProject } from "./create-mac-test.js";
import { projectE2ERuns } from "./e2e-run-projection.js";
import { captureMapSnapshot, requireLaunchSupport } from "./e2e-map-snapshot.js";
import { readMovie, retainObservations } from "./e2e-observations.js";
import {
  checkScope,
  caseIndex,
  createExecutionViews,
  type ExecutionRecord,
  type Scope,
} from "./e2e-execution-views.js";
import { resolveLaunch, type Launch, type LaunchOptions } from "./e2e-launch.js";
const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const inside = (root: string, path: string) => {
  const part = relative(root, path);
  return part && !isAbsolute(part) && part !== ".." && !part.startsWith(`..${sep}`);
};
/** Owns project consent and evidence delivery. All app actions remain upstream's. */
export function createE2EProjectService(
  root = join(process.env.RELAY_STATE_DIR || join(findWorkspaceRoot(), ".relay"), "e2e-projects"),
) {
  const admissions = new KeyedSerialQueue();
  const active = new Map<string, AbortController>();
  const live = new Map<string, ExecutionRecord>();
  const safeId = (id: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id)) throw new Error("Invalid e2e identity");
    return id;
  };
  const projectPath = (id: string) => join(root, "projects", `${safeId(id)}.json`);
  const executionPath = (id: string) => join(root, "executions", safeId(id), "execution.json");
  const progressPath = (id: string) => join(root, "executions", safeId(id), "progress.json");
  async function project(id: string): Promise<E2EProject> {
    return JSON.parse(await readFile(projectPath(id), "utf8"));
  }
  async function record(id: string): Promise<ExecutionRecord> {
    return JSON.parse(await readFile(executionPath(id), "utf8"));
  }
  async function save(value: ExecutionRecord) {
    await mkdir(join(root, "executions", value.id), { recursive: true });
    await atomicJson(executionPath(value.id), value);
  }
  const { execution, list } = createExecutionViews({
    root,
    record,
    records,
    project,
    progressPath,
    active,
    live,
  });
  async function config(path: string, chosen?: string) {
    for (const candidate of chosen
      ? [chosen]
      : ["e2e.config.ts", "e2e.config.mts", "e2e.config.js", "e2e.config.mjs"]) {
      const file = await realpath(resolve(path, candidate)).catch(() => undefined);
      if (file && inside(path, file)) return relative(path, file);
    }
    throw new Error("Choose an e2e configuration inside this project folder");
  }
  async function open(path: string, trust: string, chosen?: string, createMacTest?: MacTest) {
    if (trust !== "trusted-project") throw new Error("Explicit project trust is required");
    if (createMacTest) {
      if (chosen) throw new Error("A new project supplies its own configuration.");
      await createMacTestProject(path, createMacTest);
    }
    const resolved = await pinnedE2EProject(path);
    const configFile = await config(resolved.root, chosen);
    const tests = await discoverE2EProject(resolved.root, configFile, AbortSignal.timeout(30_000));
    const id = `e2e-project-${digest(resolved.root).slice(0, 24)}`;
    const prior = await project(id).catch(() => undefined);
    const quarantine = await readQuarantine(
      resolved.root,
      tests.filter((t) => t.kind !== "setup").map((t) => t.id),
    );
    const value: E2EProject = {
      id,
      path: resolved.root,
      name: basename(resolved.root),
      configFile,
      harness: "e2e",
      ...(quarantine.length && { quarantine }),
      version: resolved.version,
      tests,
      openedAt: prior?.openedAt ?? Date.now(),
      updatedAt: Date.now(),
    };
    await mkdir(join(root, "projects"), { recursive: true });
    await atomicJson(projectPath(id), value);
    return value;
  }
  async function records() {
    const values: ExecutionRecord[] = [];
    for (const id of await readdir(join(root, "executions")).catch(() => [])) {
      const value = await record(id).catch(() => undefined);
      if (value) values.push(value);
    }
    return values;
  }
  async function source(id: string, file: string) {
    const p = await project(id);
    if (!p.tests.some((test) => test.file === file))
      throw new Error("Source is not in this project’s discovered Tests");
    const path = await realpath(resolve(p.path, file));
    if (!inside(p.path, path)) throw new Error("Source escapes the trusted project");
    if ((await stat(path)).size > 256 * 1024) throw new Error("Source is too large to display");
    return { file, text: await readFile(path, "utf8") };
  }
  async function importEvidence(value: ExecutionRecord) {
    const p = await project(value.projectId);
    value.status = "importing";
    await save(value);
    try {
      let retainedOnly = false;
      const reportText = await readFile(join(value.output, "report.json"), "utf8").catch(
        async (error) => {
          if (error.code !== "ENOENT") throw error;
          const candidates = (await readdir(value.evidence)).filter((name) =>
            /^[a-f0-9]{64}$/.test(name),
          );
          if (candidates.length !== 1)
            throw new Error("No unambiguous retained upstream report is available");
          retainedOnly = true;
          return readFile(join(value.evidence, candidates[0]!, "report.json"), "utf8");
        },
      );
      const report = JSON.parse(reportText);
      const imported = retainedOnly
        ? await recoverImportedRun(value.evidence, report.run.id, new AbortController().signal)
        : await importFinishedRun(
            {
              report,
              status: report.run.status,
              exitCode: report.run.exitCode,
              projectRoot: p.path,
              reportPath: join(value.output, "report.json"),
              // Pinned output layout; final reporter provenance retains this root.
              artifactsRoot: join(value.output, "results"),
              traces: new Map(),
              aiTracePath: undefined,
            },
            { directory: value.evidence, ...value.requirements },
            new AbortController().signal,
          );
      value.upstreamStatus = report.run.status;
      value.finishedAt ??= Date.now();
      value.runIds = await projectE2ERuns({
        report,
        imported,
        runsRoot: runsRoot(),
        projectId: value.scope.projectId,
        ownerId: value.scope.ownerId,
        projectName: p.name,
        sourceProjectId: p.id,
      });
      if (!retainedOnly && !value.observations) {
        value.observations = await retainObservations(
          value.output,
          join(dirname(executionPath(value.id)), "movies"),
          report,
          value.launchMode === "trace",
        ).catch(() => ({}));
      }
      value.requiredCaptures = imported.receipt.coverage.expected;
      value.availableCaptures =
        imported.receipt.coverage.obligations?.filter((x) => x.state === "available").length ??
        imported.receipt.artifacts.filter(
          (x) => x.source.kind === "screenshot" && x.state === "available",
        ).length;
      value.status = imported.receipt.acceptance.evidenceComplete
        ? "complete"
        : "import-incomplete";
      const missing =
        imported.receipt.coverage.obligations?.filter((slot) => slot.state !== "available") ?? [];
      value.error =
        value.status === "import-incomplete"
          ? missing.length
            ? `Required captures unavailable: ${missing
                .slice(0, 3)
                .map((slot) => `${slot.stepLabel} (${slot.targetId}, ${slot.state})`)
                .join(
                  "; ",
                )}${missing.length > 3 ? `; ${missing.length - 3} more` : ""}. Check the capture plan and retained evidence.`
            : "Required evidence is unavailable. Restore the retained artifacts, then retry import."
          : undefined;
    } catch (error) {
      value.status = "import-incomplete";
      value.error =
        error instanceof Error && "code" in error && error.code === "ENOENT"
          ? "The upstream report or artifacts are unavailable. Check Execution output, then restore the evidence before retrying import."
          : error instanceof Error
            ? error.message
            : "Evidence import failed";
    }
    const detail = await execution(value.id);
    value.caseIndex = caseIndex(detail);
    await save(value);
    return { ...detail, status: value.status };
  }
  async function run(id: string, testId: string | undefined, scope: Scope, launch: Launch) {
    const { captureSteps, background, desktopTrace } = launch;
    const p = await project(id);
    if (active.size)
      throw new Error("An e2e execution is active; let it finish before starting another");
    const unresolved = (await records()).find(
      (execution) =>
        ["running", "importing", "interrupted"].includes(execution.status) && !execution.finishedAt,
    );
    if (unresolved)
      throw new Error(
        "An earlier execution lost its controller. Retry its evidence import after the upstream process finishes before starting another.",
      );
    const chosen = testId ? p.tests.find((test) => test.id === testId) : undefined;
    if (testId && (!chosen || chosen.disposition !== "run" || chosen.kind === "setup"))
      throw new Error("Choose an executable Test from this project");
    requireLaunchSupport(p.tests, testId, launch);
    const executionId = randomUUID();
    const directory = join(root, "executions", executionId);
    let requirements: Omit<ImportOptions, "directory"> = { requireHumanReview: true };
    const manifest = await readFile(join(p.path, "relay.evidence.json"), "utf8").catch((error) => {
      if (error.code === "ENOENT") return undefined;
      throw error;
    });
    if (manifest) {
      if (chosen) throw new Error("Run the full project to satisfy its declared capture plan");
      const parsed = JSON.parse(manifest);
      if (
        Object.keys(parsed).some(
          (key) => !["obligations", "requiredArtifactKinds", "maxArtifactBytes"].includes(key),
        )
      )
        throw new Error("Unknown evidence manifest field");
      requirements = {
        ...importRequirements({ ...parsed, directory: root, requireHumanReview: true }),
        ...(parsed.maxArtifactBytes === undefined
          ? {}
          : { maxArtifactBytes: parsed.maxArtifactBytes }),
      };
    }
    const configurationPath = join(p.path, `.relay-e2e-${executionId}.mjs`);
    let reporter: string;
    try {
      reporter = createRequire(import.meta.url).resolve("@relay/e2e");
    } catch {
      reporter = join(dirname(fileURLToPath(import.meta.url)), "relay-e2e-reporter.mjs");
    }
    await stat(reporter);
    const evidence = join(directory, "import");
    await writeFile(
      configurationPath,
      `import config from ${JSON.stringify(pathToFileURL(resolve(p.path, p.configFile)).href)};\nimport {relayReporter} from ${JSON.stringify(pathToFileURL(reporter).href)};\nexport default {...config,reporters:[...(config.reporters??['list']),relayReporter(${JSON.stringify({ directory: evidence, progressPath: progressPath(executionId), ...requirements })})]};\n`,
      { flag: "wx", mode: 0o600 },
    );
    const value: ExecutionRecord = {
      id: executionId,
      projectId: id,
      ...(chosen ? { selectedCaseId: chosen.id } : {}),
      launchMode: desktopTrace
        ? "trace"
        : background
          ? "background"
          : captureSteps
            ? "screenshots"
            : "standard",
      status: "running",
      startedAt: Date.now(),
      runIds: [],
      logs: "",
      output: join(p.path, ".relay", "e2e", executionId, "upstream"),
      evidence,
      requirements,
      configurationPath,
      scope,
    };
    const args = ["--config", configurationPath, "--output", value.output];
    let backgroundJourneys: string[] | undefined;
    try {
      if (chosen) {
        // The runner matches joined titles and can expand a serial group. Ask
        // its pinned CLI what these exact flags select before running actions.
        const source = chosen.source as { line?: number } | undefined;
        const line = source?.line;
        const file =
          line && Number.isSafeInteger(line) && line > 0 ? chosen.file + ":" + line : chosen.file;
        const selection = [
          "--grep",
          `^${chosen.titlePath.join(" ").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`,
          "--target",
          chosen.target,
          "--",
          file,
        ] as const;
        const pairs = await discoverE2EProject(
          p.path,
          configurationPath,
          AbortSignal.timeout(30_000),
          selection,
          captureSteps,
          background,
        );
        const selected = pairs.filter(
          (pair) => pair.kind !== "setup" && pair.disposition === "run",
        );
        if (selected.length !== 1 || selected[0]?.id !== chosen.id)
          throw Error(
            "This selection does not run just the chosen case. Refresh tests or use Run project for grouped cases.",
          );
        args.push(...selection);
      }
      const snapshot = await captureMapSnapshot(
        root,
        p.path,
        configurationPath,
        chosen?.id,
        launch,
      );
      value.mapDigest = snapshot.digest;
      backgroundJourneys = snapshot.backgroundJourneys;
      await save(value);
    } catch (error) {
      await rm(configurationPath, { force: true });
      throw error;
    }
    live.set(executionId, value);
    const controller = new AbortController();
    active.set(executionId, controller);
    void (async () => {
      try {
        const result = await runE2EProject({
          projectRoot: p.path,
          trust: "trusted-project",
          captureSteps,
          background,
          backgroundJourneys,
          desktopTrace,
          args,
          signal: controller.signal,
          onOutput: (_stream, text) => {
            value.logs = (value.logs + text).slice(-32 * 1024);
          },
        });
        value.exitCode = result.exitCode;
        value.finishedAt = Date.now();
        await importEvidence(value);
      } catch (error) {
        value.status = "interrupted";
        value.error = error instanceof Error ? error.message : "Execution interrupted";
        await save(value);
      } finally {
        active.delete(executionId);
        live.delete(executionId);
        await rm(configurationPath, { force: true });
      }
    })();
    return execution(executionId);
  }
  return {
    list,
    open,
    execution,
    source,
    refresh: async (id: string) => {
      const p = await project(id);
      return open(p.path, "trusted-project", p.configFile);
    },
    run: (id: string, testId: string | undefined, scope: Scope, options: LaunchOptions = {}) =>
      admissions.run("execution", () => run(id, testId, scope, resolveLaunch(options))),
    movie: async (id: string, caseId: string, scope: Scope) => {
      const value = await record(id);
      checkScope(value, scope);
      const hash = value.observations?.[caseId]?.videoHash;
      if (
        value.launchMode !== "trace" ||
        !hash ||
        !value.caseIndex?.some((row) => row.caseId === caseId && value.runIds.includes(row.runId))
      )
        throw Error("Video unavailable");
      return readMovie(join(dirname(executionPath(id)), "movies"), hash);
    },
    cancel: async (id: string, scope?: Scope) => {
      const controller = active.get(id);
      const value = live.get(id);
      if (!controller || !value)
        throw new Error("This execution is not controlled by the current Relay process");
      checkScope(value, scope);
      controller.abort();
      return execution(id, scope);
    },
    retryImport: (id: string, scope: Scope) =>
      admissions.run("execution", async () => {
        if (active.has(id)) throw new Error("The execution is still active");
        const value = await record(id);
        checkScope(value, scope);
        const controller = new AbortController();
        active.set(id, controller);
        live.set(id, value);
        try {
          return await importEvidence(value);
        } finally {
          active.delete(id);
          live.delete(id);
        }
      }),
  };
}
