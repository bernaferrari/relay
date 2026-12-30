import * as z from "zod/v4";
import { fleetInputSchemas, fleetOutputSchemas } from "./e2e-fleet.js";
export * from "./e2e-fleet.js";

export const currentE2ERunnerVersion = "0.26.1";
import { macTestSchema } from "./desktop-recording.js";
export * from "./desktop-recording.js";
export * from "./desktop-replay.js";
/** Only the importing runner knows whether retries changed a verdict. */
export function hasFlakyExecution(artifacts: unknown): boolean {
  return (
    Array.isArray(artifacts) &&
    artifacts.some(
      (item) => item?.kind === "e2e-execution" && item.data?.upstreamStatus === "flaky",
    )
  );
}

const mapSteps = z
  .array(
    z
      .object({
        key: z.string().regex(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$/),
        action: z.string().min(1).max(256),
        from: z.string().min(1).max(256),
        to: z.string().min(1).max(256),
        check: z.string().min(1).max(1024),
      })
      .strict(),
  )
  .max(256);

const test = z
  .object({
    id: z.string(),
    file: z.string(),
    title: z.string(),
    titlePath: z.array(z.string()),
    target: z.string(),
    agent: z.string(),
    disposition: z.enum(["run", "skip"]),
    mapSteps: mapSteps.optional(),
    captureSteps: z.literal(true).optional(),
    background: z.literal(true).optional(),
    desktopTrace: z.literal(true).optional(),
  })
  .passthrough();
export const e2eProjectSchema = z
  .object({
    id: z.string(),
    name: z.string(),
    path: z.string(),
    configFile: z.string(),
    harness: z.literal("e2e"),
    version: z.enum(["0.20.0", "0.25.0", currentE2ERunnerVersion]),
    tests: z.array(test),
    quarantine: z
      .array(
        z.strictObject({
          caseId: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/),
          owner: z
            .string()
            .max(48)
            .regex(/^team-[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/),
          reason: z.string().regex(/^[A-Z][A-Z0-9]{1,11}-[1-9][0-9]{0,9}$/),
          expiresAt: z.int().positive().max(8640000000000000),
        }),
      )
      .max(10000)
      .optional(),
    openedAt: z.number(),
    updatedAt: z.number(),
  })
  .strict();
const stamp = z.number().int().nonnegative().max(8640000000000000);
const stateId = z.string().regex(/^[a-f0-9]{16}$/);
const context = {
  build: z
    .string()
    .regex(/^[0-9][a-zA-Z0-9.+_-]{0,47}(?: \([0-9][a-zA-Z0-9.+_-]{0,47}\))?$/)
    .optional(),
  platform: z
    .string()
    .regex(/^macOS(?: \d{1,3}\.\d{1,3}\.\d{1,3} (?:arm64|x86_64))?$/)
    .optional(),
};
export const desktopObservationSchema = z
  .object({
    version: z.literal(1),
    mode: z.enum(["metadata", "trace"]),
    ...context,
    startedAt: stamp,
    endedAt: stamp,
    samples: z
      .array(
        z
          .object({
            at: stamp,
            cpuPercent: z.number().nonnegative().max(100000),
            rssBytes: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(600),
    states: z
      .array(
        z
          .object({
            at: stamp,
            id: stateId,
            controls: z.number().int().nonnegative(),
            disabled: z.number().int().nonnegative(),
            roles: z.partialRecord(
              z.enum([
                "button",
                "textbox",
                "group",
                "text",
                "menuitem",
                "menu",
                "combobox",
                "link",
                "heading",
                "checkbox",
                "radio",
                "tablist",
                "image",
              ]),
              z.number().int().nonnegative(),
            ),
          })
          .strict(),
      )
      .max(512),
    video: z
      .object({
        path: z.literal("desktop-window.mp4"),
        startedAt: stamp,
        endedAt: stamp,
        coveredFrames: z.number().int().positive().max(2000).optional(),
      })
      .strict()
      .optional(),
    issue: z.string().max(256).optional(),
  })
  .strict();
export type DesktopObservation = z.output<typeof desktopObservationSchema>;
const resultDetails = {
  ...context,
  initialState: stateId.optional(),
  finding: z
    .enum(["background", "environment", "automation", "precondition", "assertion", "unknown"])
    .optional(),
};
const caseResult = z
  .object({
    ...resultDetails,
    caseId: z.string(),
    runId: z.string(),
    status: z.string(),
    upstreamStatus: z.string().optional(),
    durationMs: z.number().nonnegative().optional(),
  })
  .strict();
export const maxE2EStepsPerCase = 128;
export const maxE2EHistoryCases = 16_384;
export const maxE2EActionsPerStep = 64;
export const maxE2EActionsPerExecution = 16_384;
const stepStatus = z.enum(["passed", "failed", "skipped", "incomplete"]);
const executionAction = z
  .object({
    // Operation names only. Locator text, input and runner labels stay private.
    label: z.enum([
      "Open app",
      "Capture screen",
      "Read screen",
      "Click",
      "Tap",
      "Swipe",
      "Fill field",
      "Press key",
      "Read visibility",
      "Hover",
      "Type text",
      "Check visibility",
      "Check hidden state",
      "Check enabled state",
      "Check disabled state",
      "Check field value",
      "Check text",
      "Check",
      "Action",
    ]),
    status: stepStatus,
    offsetMs: z.number().nonnegative().optional(),
    durationMs: z.number().nonnegative().optional(),
  })
  .strict();
const executionStep = z
  .object({
    startedAt: stamp.optional(),
    label: z.string().min(1).max(256),
    status: stepStatus,
    durationMs: z.number().nonnegative().optional(),
    actions: z.array(executionAction).max(maxE2EActionsPerStep).optional(),
    actionsTruncated: z.boolean().optional(),
    // Retained PNG basename. Image access uses the existing scoped run route.
    frameFile: z
      .string()
      .regex(/^[a-f0-9]{64}\.png$/)
      .optional(),
  })
  .strict();
export const e2eExecutionSchema = z
  .object({
    id: z.string(),
    projectId: z.string(),
    selectedCaseId: z.string().optional(),
    launchMode: z.enum(["standard", "background", "screenshots", "trace"]).optional(),
    status: z.enum(["running", "importing", "complete", "interrupted", "import-incomplete"]),
    activeSteps: z.array(z.string().max(256)).max(8).optional(),
    startedAt: z.number(),
    finishedAt: z.number().optional(),
    upstreamStatus: z.string().optional(),
    exitCode: z.number().nullable().optional(),
    runIds: z.array(z.string()),
    // The project index returns each case once, on its most recent execution.
    // Full execution details include live evidence and review counts.
    latestCases: z.array(caseResult).optional(),
    // Whole indexes of recent executions, newest first within the list budget.
    // Omitted means history was not included. [] means there were no results.
    caseHistory: z.array(caseResult).max(maxE2EHistoryCases).optional(),
    results: z
      .array(
        z
          .object({
            ...resultDetails,
            observation: desktopObservationSchema.optional(),
            runId: z.string(),
            title: z.string(),
            status: z.string(),
            caseId: z.string().optional(),
            upstreamStatus: z.string().optional(),
            blockedReason: z.string().optional(),
            // Case time includes retries. The ordered path is the final attempt only.
            durationMs: z.number().nonnegative().optional(),
            steps: z.array(executionStep).max(maxE2EStepsPerCase).optional(),
            stepsKind: z.enum(["named", "actions"]).optional(),
            stepsTruncated: z.boolean().optional(),
            // The declaration at launch. [] means no mapping. Older executions
            // and unavailable snapshots omit this field entirely.
            mapSteps: mapSteps.optional(),
          })
          .strict(),
      )
      .optional(),
    logs: z.string(),
    error: z.string().optional(),
    requiredCaptures: z.number().optional(),
    availableCaptures: z.number().optional(),
    pendingReview: z.number().optional(),
    accepted: z.number().optional(),
    issues: z.number().optional(),
  })
  .strict();
export type E2EProject = z.output<typeof e2eProjectSchema>;
export type E2EExecution = z.output<typeof e2eExecutionSchema>;
const projectId = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/);
export const e2eOperationInputSchemas = {
  ...fleetInputSchemas,
  "e2e.project.list": z.object({}).strict(),
  "e2e.project.open": z
    .object({
      path: z.string().min(1).max(4096),
      trust: z.literal("trusted-project"),
      configFile: z.string().min(1).optional(),
      createMacTest: macTestSchema.optional(),
    })
    .strict(),
  "e2e.project.refresh": z.object({ projectId }).strict(),
  "e2e.project.source": z.object({ projectId, file: z.string().min(1).max(4096) }).strict(),
  "e2e.project.run": z
    .object({
      projectId,
      testId: z.string().min(1).optional(),
      captureSteps: z.literal(true).optional(),
      background: z.literal(true).optional(),
      desktopTrace: z.literal(true).optional(),
    })
    .strict()
    .refine((run) => !(run.background && run.desktopTrace), {
      message: "Window recording needs a foreground run.",
    })
    .refine((run) => !(run.background && run.captureSteps), {
      message: "Background runs cannot capture screenshots. Covered windows can show stale images.",
    }),
  "e2e.execution.get": z.object({ executionId: projectId }).strict(),
  "e2e.execution.cancel": z.object({ executionId: projectId }).strict(),
  "e2e.execution.retry-import": z.object({ executionId: projectId }).strict(),
};
export const e2eOperationOutputSchemas = {
  ...fleetOutputSchemas,
  "e2e.project.list": z
    .object({ projects: z.array(e2eProjectSchema), executions: z.array(e2eExecutionSchema) })
    .strict(),
  "e2e.project.open": z.object({ project: e2eProjectSchema }).strict(),
  "e2e.project.refresh": z.object({ project: e2eProjectSchema }).strict(),
  "e2e.project.source": z.object({ file: z.string(), text: z.string() }).strict(),
  "e2e.project.run": z.object({ execution: e2eExecutionSchema }).strict(),
  "e2e.execution.get": z.object({ execution: e2eExecutionSchema }).strict(),
  "e2e.execution.cancel": z.object({ execution: e2eExecutionSchema }).strict(),
  "e2e.execution.retry-import": z.object({ execution: e2eExecutionSchema }).strict(),
};
export type E2EOperationMap = {
  [K in keyof typeof e2eOperationInputSchemas]: {
    input: z.output<(typeof e2eOperationInputSchemas)[K]>;
    output: z.output<(typeof e2eOperationOutputSchemas)[K]>;
  };
};
