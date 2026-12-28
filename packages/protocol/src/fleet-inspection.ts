import * as z from "zod/v4";

const hash = z.string().regex(/^[a-f0-9]{64}$/);
const label = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/);
const count = z.int().nonnegative();
const position = z.int().positive();
const state = z.enum(["passed", "failed", "unknown"]);
export const fleetFocusSchema = z.strictObject({
  jobId: label,
  index: position.max(128),
  digest: hash,
  caseHash: hash,
});
export type FleetFocus = z.output<typeof fleetFocusSchema>;
export const mediaKinds = [
  "image/png",
  "image/jpeg",
  "video/mp4",
  "video/webm",
  "text/plain",
] as const;
export const mediaSchema = z.strictObject({
  hash,
  type: z.enum(mediaKinds),
  atMs: count.optional(),
  attempt: position,
  step: position.optional(),
});
export type FleetMedia = z.output<typeof mediaSchema>;
export const operationNames = [
  "Check",
  "Step",
  "Agent action",
  "Action",
  "click",
  "tap",
  "open",
  "press",
  "scroll",
  "fill",
  "type",
  "launch",
  "close",
  "screenshot",
  "waitFor",
  "focus",
] as const;
const step = z.strictObject({
  index: position,
  status: state,
  operation: z.enum(operationNames),
  atMs: count.optional(),
  durationMs: count,
  line: position.optional(),
});
const attempt = z.strictObject({
  index: position,
  status: state,
  durationMs: count,
  atMs: count.optional(),
  cleaned: z.boolean(),
  steps: z.array(step).max(2000),
});
const observation = z.strictObject({
  jobId: label,
  digest: hash,
  index: position.max(128),
  createdAt: count,
  durationMs: count,
  sameBuild: z.boolean(),
  sameProject: z.boolean(),
  passed: z.boolean(),
  available: z.boolean(),
});
export const inspectionSchema = z.strictObject({
  focus: fleetFocusSchema,
  reportHash: hash,
  durationMs: count,
  result: z.enum(["passed", "review", "blocked"]),
  category: z.enum([
    "passed",
    "infrastructure",
    "cleanup",
    "selector",
    "ambiguous",
    "assertion",
    "review",
    "setup",
    "retry",
  ]),
  mixed: z.boolean(),
  truncated: z.boolean(),
  attempts: z.array(attempt).max(20),
  history: z.array(observation).max(16),
  media: z.array(mediaSchema).max(100),
});
export type FleetInspection = z.output<typeof inspectionSchema>;
export const inviteSchema = z.strictObject({
  code: z.string().regex(/^[\w-]{43}$/),
  expiresAt: count,
});
export const changeSchema = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("invite"), worker: label, revision: count }),
  z.strictObject({
    action: z.literal("configure"),
    worker: label,
    profile: label,
    revision: count,
  }),
]);
export type FleetChange = z.output<typeof changeSchema>;
export const workerAgentSchema = z.strictObject({
  seenAt: count.optional(),
  current: label.optional(),
  desired: label.optional(),
  profiles: z.array(label).max(32),
  issue: z.enum(["profile", "start", "preflight"]).optional(),
  paired: z.boolean(),
  invitedUntil: count.optional(),
});
export type WorkerAgent = z.output<typeof workerAgentSchema>;
