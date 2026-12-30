import * as z from "zod/v4";
import { browserCaseProfileSchema } from "../browser/browser-case-profile.js";
import type { ActionSpec } from "./app-map.js";
import { recipeStepSchema, stepTargetSchema } from "../recipe/recipe-step-schema.js";
const id = z.string().min(1);
const at = z.number();
const targetCapabilitySchema = z.enum([
  "snapshot",
  "screenshot",
  "stream",
  "recording",
  "tap",
  "type",
  "scroll",
  "clipboard",
  "network",
  "logs",
  "permissions",
  "location",
  "rotation",
  "lock-screen",
  "app-switcher",
  "install",
  "launch",
]);

export const targetProfileSchema = z
  .object({
    id,
    targetId: id,
    source: z.enum(["device", "browser"]),
    platform: z.enum(["android", "ios", "browser"]),
    name: z.string(),
    model: z.string().optional(),
    androidAvdName: z.string().optional(),
    observedAndroidAvdName: z.string().optional(),
    osVersion: z.string().optional(),
    viewport: z.object({ width: z.number(), height: z.number() }).strict().optional(),
    browserCaseProfile: browserCaseProfileSchema.optional(),
    capabilities: z.array(targetCapabilitySchema),
    observedAt: at,
  })
  .strict();

export const captureCoverageSchema = z.enum(["inspect", "transition"]);

const actionMetadataShape = {
  id,
  label: z.string().optional(),
  coverage: captureCoverageSchema.optional(),
  optional: z.boolean().optional(),
  when: z
    .object({
      target: stepTargetSchema,
      condition: z.enum(["present", "absent"]),
      region: z
        .object({
          minX: z.number().optional(),
          maxX: z.number().optional(),
          minY: z.number().optional(),
          maxY: z.number().optional(),
        })
        .strict()
        .optional(),
    })
    .strict()
    .optional(),
} as const;

export const assertionSpecSchema = z.union([
  z.object({ kind: z.literal("screen"), screenId: id }).strict(),
  z
    .object({
      kind: z.literal("target"),
      target: stepTargetSchema,
      condition: z.enum(["visible", "gone"]),
      timeoutMs: z.number().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("layout"),
      relation: z.literal("non-overlap"),
      first: stepTargetSchema,
      second: stepTargetSchema,
      timeoutMs: z.number().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("content"),
      input: z.string(),
      expected: z.string(),
      match: z.enum(["exact", "equals", "contains", "not-contains", "number-equals", "field"]),
      field: z.string().optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("visual"),
      criteria: z.array(z.string()),
      region: z
        .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
        .strict()
        .optional(),
      requireAgreement: z.boolean().optional(),
      provider: z.string().optional(),
      model: z.string().optional(),
      secondProvider: z.string().optional(),
      secondModel: z.string().optional(),
    })
    .passthrough(),
]);

export const actionSpecSchema: z.ZodType<ActionSpec> = z.union([
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("recorded"),
      entranceCaptureVersion: z.literal(1).optional(),
      takeId: id,
      takeRevision: z.number(),
      steps: z.array(recipeStepSchema),
      evidenceIds: z.array(z.string()),
    })
    .strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("steps"),
      steps: z.array(recipeStepSchema),
    })
    .strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("tap"),
      target: stepTargetSchema,
      fallbackTargets: z.array(stepTargetSchema).optional(),
      expectedApp: z.string().optional(),
    })
    .strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("text"),
      text: z.string(),
      target: stepTargetSchema.optional(),
    })
    .strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("gesture"),
      gesture: z.union([
        z
          .object({
            kind: z.literal("swipe"),
            from: z.object({ x: z.number(), y: z.number() }).strict(),
            to: z.object({ x: z.number(), y: z.number() }).strict(),
            durationMs: z.number().optional(),
          })
          .strict(),
        z
          .object({
            kind: z.literal("scroll"),
            direction: z.enum(["up", "down"]),
            amount: z.number().optional(),
          })
          .strict(),
      ]),
    })
    .strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("reveal"),
      target: stepTargetSchema,
      direction: z.enum(["up", "down", "auto"]).optional(),
      maxAttempts: z.number().optional(),
    })
    .strict(),
  z.object({ ...actionMetadataShape, kind: z.literal("back") }).strict(),
  z.object({ ...actionMetadataShape, kind: z.literal("home") }).strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("app"),
      action: z.literal("open"),
      app: z.string().optional(),
      url: z.string().optional(),
      relaunch: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("app"),
      action: z.literal("close"),
      app: z.string(),
    })
    .strict(),
  z.object({ ...actionMetadataShape, kind: z.literal("wait"), ms: z.number() }).strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("assertion"),
      assertion: assertionSpecSchema,
    })
    .strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("routine"),
      routineId: id,
      bindings: z.record(z.string(), z.string()).optional(),
    })
    .strict(),
  z
    .object({
      ...actionMetadataShape,
      kind: z.literal("passive"),
      reason: z.enum(["automatic", "observe-only", "external"]),
    })
    .strict(),
]);
