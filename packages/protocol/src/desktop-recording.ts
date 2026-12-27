import * as z from "zod/v4";

export const macAppSchema = z
  .string()
  .trim()
  .max(4096)
  .regex(
    /^(?:[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+|\/[^\p{Cc}]+\.app)$/u,
    "Enter a bundle ID or an absolute .app path.",
  );
const label = z
  .string()
  .trim()
  .min(1)
  .max(256)
  .regex(/^[^\p{Cc}]+$/u);
export const desktopLocatorKinds = [
  "id",
  "button",
  "textbox",
  "combobox",
  "menuitem",
  "checkbox",
  "link",
  "radio",
  "heading",
  "text",
] as const;
const coordinate = z.int().min(0).max(32767);
const target = z.union([
  z.strictObject({
    by: z.literal("id"),
    label,
    role: z
      .enum(["button", "textbox", "checkbox", "link", "radio", "combobox", "menuitem"])
      .optional(),
  }),
  z.strictObject({ by: z.enum(desktopLocatorKinds).exclude(["id"]), label }),
  z
    .strictObject({
      by: z.literal("point"),
      x: coordinate,
      y: coordinate,
      width: coordinate.positive(),
      height: coordinate.positive(),
    })
    .refine((p) => p.x < p.width && p.y < p.height),
]);
export const desktopKeys = [
  "Enter",
  "Tab",
  "Shift+Tab",
  "Escape",
  "Meta+a",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
] as const;
const click = z.strictObject({ kind: z.literal("click"), target });
const press = z.strictObject({ kind: z.literal("press"), key: z.enum(desktopKeys) });
const scroll = z.strictObject({
  kind: z.literal("scroll"),
  direction: z.enum(["up", "down", "left", "right"]),
});
// No user text crosses native IPC. Only an explicit, reviewed example can be saved.
const input = z.strictObject({
  kind: z.literal("input"),
  text: z
    .string()
    .min(1)
    .max(512)
    .regex(/^[^\p{Cc}]+$/u),
});
export const desktopStepSchema = z.discriminatedUnion("kind", [click, press, scroll, input]);
export type DesktopStep = z.output<typeof desktopStepSchema>;
const eventStep = z.discriminatedUnion("kind", [
  click,
  press,
  scroll,
  z.strictObject({ kind: z.literal("input"), text: z.literal("") }),
  z.strictObject({ kind: z.literal("gap") }),
]);
export const desktopEventSchema = z.union([
  z.strictObject({ kind: z.enum(["recording", "paused", "stopped"]) }),
  z.strictObject({ kind: z.literal("error"), message: z.string().max(512) }),
  z.strictObject({ kind: z.literal("step"), step: eventStep }),
]);
export type DesktopEvent = z.output<typeof desktopEventSchema>;
export type DesktopRecorder = {
  choosePath(kind: "app" | "project" | "parent"): Promise<string | undefined>;
  start(app: string): Promise<void>;
  stop(): Promise<void>;
  subscribe(listener: (event: DesktopEvent) => void): () => void;
};
export const macTestSchema = z
  .strictObject({
    app: macAppSchema,
    role: z.enum(desktopLocatorKinds),
    label,
    steps: z.array(desktopStepSchema).min(1).max(200).optional(),
    physicalInput: z.literal(true).optional(),
  })
  .refine(
    (test) => Boolean(test.physicalInput) === requiresPointer(test.steps ?? []),
    "Confirm physical input for coordinate clicks.",
  );
export type MacTest = z.output<typeof macTestSchema>;
export function requiresPointer(steps: readonly (DesktopStep | { kind: "gap" })[]) {
  return steps.some((s) => s.kind === "click" && s.target.by === "point");
}
