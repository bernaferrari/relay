import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  importedRunEvidence,
  persistPersistedRun,
  redactSensitiveEvidenceValue,
  type PersistedRun,
} from "@relay/core";
import { z } from "zod";
import { CliError, ExitCode } from "./errors.js";

const timestamp = z.number().nonnegative();
const status = z.enum(["passed", "failed", "timedOut", "skipped", "interrupted"]);
const testSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  file: z.string(),
  line: z.int(),
  target: z.string(),
  outcome: z.enum(["expected", "unexpected", "flaky", "skipped"]),
  expectedStatus: status,
  attempts: z.array(
    z.object({
      status,
      start: timestamp,
      duration: timestamp,
      error: z.string().optional(),
      steps: z.array(
        z.object({
          title: z.string(),
          api: z.enum(["test.step", "expect", "hook"]),
          skipped: z.boolean(),
          start: timestamp,
          duration: timestamp,
          error: z.string().optional(),
        }),
      ),
      screenshots: z.array(
        z.object({
          name: z.string(),
          file: z
            .string()
            .regex(/^[a-f0-9-]{36}\.png$/u)
            .optional(),
        }),
      ),
    }),
  ),
});
const reportSchema = z.object({
  version: z.string().optional(),
  errors: z.array(z.string()),
  status: z.enum(["passed", "failed", "timedout", "interrupted"]),
  start: timestamp,
  tests: z.array(testSchema),
});

export type PlaywrightTest = z.infer<typeof testSchema>;
type Context = {
  directory: string;
  suite: string;
  root: string;
  ownerId: string;
  projectId: string;
  sourceRevision?: PersistedRun["sourceRevision"];
};

export function playwrightVerdict(
  test: PlaywrightTest,
): Pick<PersistedRun, "status" | "outcome" | "error" | "failureCategory"> {
  const last = test.attempts.at(-1);
  if (last?.status === "interrupted") return { status: "cancelled", outcome: "cancelled" };
  if (!last || last.status === "skipped" || test.outcome === "skipped")
    return { status: "blocked", outcome: "uncertain", error: "Playwright skipped this test." };
  if (test.outcome === "unexpected" || last.status !== test.expectedStatus) {
    const error = last.error ?? `Expected ${test.expectedStatus}, observed ${last.status}`;
    // Only honor an explicit sign-in precondition, never a test title or
    // arbitrary quoted page text in an assertion diff.
    if (/^(?:Error: )?Sign-in required\.(?:\s|$)/iu.test(error)) {
      return {
        status: "blocked",
        outcome: "harness-failure",
        failureCategory: "target-state",
        error: error.replace(/^(?:Error: )?Sign-in required\./iu, "Sign-in required."),
      };
    }
    const setup = last.steps.some((step) => step.api === "hook" && step.error);
    if (
      setup ||
      /(?:browserType\.launch:|browser has been closed|ECONNREFUSED|ERR_NAME_NOT_RESOLVED)/u.test(
        error,
      )
    )
      return {
        status: "blocked",
        outcome: "harness-failure",
        failureCategory: "environment",
        error,
      };
    const assertion = last.steps.some((step) => step.api === "expect" && step.error);
    // An assertion's call log can also say “waiting for getByRole” when the
    // node exists but contains the wrong value.
    const locator =
      /(?:strict mode violation|element\(s\) not found)/iu.test(error) ||
      (!assertion && /waiting for (?:locator\(|getBy\w+\()/iu.test(error));
    return {
      status: "failed",
      outcome: "product-failure",
      failureCategory: locator ? "locator" : assertion ? "deterministic-assertion" : "action",
      error,
    };
  }
  // test.fail() is a known failure. Playwright accepts it, but it does not prove the product works.
  if (last.status !== "passed")
    return { status: "blocked", outcome: "uncertain", error: last.error ?? "Expected failure" };
  return { status: "succeeded", outcome: "passed" };
}

async function addAttempt(
  run: PersistedRun,
  attempt: PlaywrightTest["attempts"][number],
  number: number,
  directory: string,
) {
  for (const step of attempt.steps) {
    run.steps.push({
      id: `step-${run.steps.length}`,
      index: run.steps.length,
      attempt: number,
      kind: step.api === "hook" ? "Setup" : "Verify",
      title: step.title,
      startedAt: step.start,
      finishedAt: step.start + step.duration,
      durationMs: step.duration,
      status: step.error ? "error" : step.skipped ? undefined : "ok",
      tone: step.error ? "fail" : step.skipped ? "dim" : "pass",
      frames: [],
      glyphs: [],
      log: JSON.stringify({
        api: step.api,
        label: step.title,
        error: step.error ? { message: step.error } : undefined,
      }),
    });
  }
  const capturedAt = attempt.start + attempt.duration;
  for (const shot of attempt.screenshots) {
    const checkpointId = `shot-${run.artifacts.length}`;
    const path = shot.file ? `frames/${shot.file}` : undefined;
    let imageSha256: string | undefined;
    if (shot.file && path) {
      await copyFile(join(directory, shot.file), join(run.dir, path));
      const bytes = await readFile(join(run.dir, path));
      imageSha256 = createHash("sha256").update(bytes).digest("hex");
      run.frames.push({
        path,
        caption: shot.name,
        capturedAt,
        mime: "image/png",
        imageSha256,
        width: bytes.readUInt32BE(16),
        height: bytes.readUInt32BE(20),
        bytes: bytes.length,
      });
    }
    if (number === run.attempts)
      run.artifacts.push({
        kind: "capture-review",
        capturedAt,
        data: {
          checkpointId,
          caption: shot.name,
          attempt: number,
          invocation: run.action,
          configuration: { app: "Playwright", browser: run.serial },
          ...(path ? { framePath: path, imageSha256, mime: "image/png" } : { status: "missing" }),
        },
      });
  }
}

export async function importPlaywrightResults(context: Context) {
  const file = join(context.directory, "results.json");
  const info = await stat(file).catch(() => undefined);
  if (!info?.isFile() || info.size > 128 * 1024 * 1024)
    throw new CliError(
      "Playwright did not produce a readable Relay report (128 MiB limit). Check the project's Playwright version and configuration.",
      ExitCode.blocked,
    );
  let report;
  try {
    report = reportSchema.parse(
      redactSensitiveEvidenceValue(JSON.parse(await readFile(file, "utf8"))),
    );
  } catch {
    throw new CliError("Invalid Playwright report. No Runs were imported.", ExitCode.validation);
  }
  const executionId = randomUUID();
  const suiteId = createHash("sha256").update(context.suite).digest("hex").slice(0, 32);
  const runs = [];
  await mkdir(context.root, { recursive: true });
  for (const test of report.tests) {
    const id = `playwright-${randomUUID()}`;
    const dir = join(context.root, id);
    const first = test.attempts[0];
    const last = test.attempts.at(-1);
    const finishedAt = last ? last.start + last.duration : report.start;
    const title = `Playwright · ${test.title} · ${test.target}`;
    const inputDigest = createHash("sha256").update(JSON.stringify(test)).digest("hex");
    const testId = createHash("sha256")
      .update(JSON.stringify([test.id, test.target]))
      .digest("hex")
      .slice(0, 32);
    const run: PersistedRun = {
      schemaVersion: 5,
      id,
      dir,
      title,
      inputDigest,
      projectId: context.projectId,
      ownerId: context.ownerId,
      sourceRevision: context.sourceRevision,
      action: `playwright:${suiteId}:${testId}`,
      platform: "browser",
      serial: test.target,
      deviceName: test.target,
      ...playwrightVerdict(test),
      attempts: test.attempts.length,
      queuedAt: report.start,
      startedAt: first?.start ?? report.start,
      finishedAt,
      durationMs: test.attempts.reduce((sum, a) => sum + a.duration, 0),
      writtenAt: Date.now(),
      resolvedInputs: {},
      logs: [],
      steps: [],
      frames: [],
      referenceReviewMode: "human",
      artifacts: [
        {
          kind: "e2e-execution",
          capturedAt: finishedAt,
          data: {
            harness: "playwright",
            runnerVersion: report.version,
            upstreamRunId: executionId,
            testId: test.id,
            sourceFile: test.file,
            sourceLine: test.line,
            targetId: test.target,
            platform: "web",
            upstreamStatus: test.outcome,
            expectedStatus: test.expectedStatus,
            finalAttempt: test.attempts.length,
            attempts: test.attempts.map(({ status, duration, error }) => ({
              status,
              duration,
              error,
            })),
          },
        },
      ],
    };
    await mkdir(dir, { mode: 0o700 });
    try {
      await mkdir(join(dir, "frames"));
      for (const [index, attempt] of test.attempts.entries())
        await addAttempt(run, attempt, index + 1, context.directory);
      run.frameCount = run.frames.length;
      run.evidence = importedRunEvidence(run);
      await persistPersistedRun(context.root, run, run, "playwright-import");
    } catch (error) {
      await rm(dir, { recursive: true, force: true });
      throw error;
    }
    runs.push({
      id,
      title,
      status: run.status,
      outcome: test.outcome,
      attempts: run.attempts,
      frames: run.frameCount,
      error: run.error,
    });
  }
  return {
    tests: report.tests,
    suiteId,
    executionId,
    status: report.status,
    errors: report.errors,
    runs,
  };
}
