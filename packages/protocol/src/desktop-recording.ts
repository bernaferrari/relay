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
  "group",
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
  "Meta+f",
  "Meta+k",
  "Meta+,",
  "Meta+Shift+p",
  "Meta+Enter",
  "Shift+Enter",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
] as const;
const click = z.strictObject({ kind: z.literal("click"), target });
const drag = z
  .strictObject({
    kind: z.literal("drag"),
    width: coordinate.positive(),
    height: coordinate.positive(),
    path: z
      .array(z.strictObject({ x: coordinate, y: coordinate }))
      .min(2)
      .max(64),
  })
  .refine(
    ({ path, width, height }) =>
      path.every((p) => p.x < width && p.y < height) &&
      path.some((p) => p.x !== path[0]?.x || p.y !== path[0]?.y),
  );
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
// Assertions belong to review, never to native capture. Scoping keeps a
// notification or the user's own draft from satisfying the wrong check.
const check = z.strictObject({
  kind: z.literal("check"),
  role: z.enum(desktopLocatorKinds),
  label,
  scope: label.optional(),
  state: z.enum(["visible", "hidden"]).optional(),
  timeoutMs: z.int().min(1000).max(300000).optional(),
});
// The handoff URL and session belong to the local runner. Neither crosses IPC
// or becomes part of a saved project.
const browser = z.strictObject({
  kind: z.literal("browser"),
  origin: z
    .string()
    .max(2048)
    .refine((value) => {
      const url = URL.parse(value);
      return (
        url?.origin === value &&
        (url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))
      );
    }, "Use the exact HTTPS origin, or HTTP on 127.0.0.1 for a local test."),
  approveButton: label,
  confirmationText: label,
  timeoutMs: z.int().min(1000).max(300000).optional(),
});
export const desktopStepSchema = z.discriminatedUnion("kind", [
  click,
  drag,
  press,
  scroll,
  input,
  check,
  browser,
]);
export type DesktopStep = z.output<typeof desktopStepSchema>;
const eventStep = z.discriminatedUnion("kind", [
  click,
  drag,
  press,
  scroll,
  z.strictObject({ kind: z.literal("input"), text: z.literal("") }),
  z.strictObject({ kind: z.literal("gap") }),
]);
export const desktopEventSchema = z.union([
  z.strictObject({ kind: z.enum(["paused", "stopped"]) }),
  z.strictObject({ kind: z.literal("recording"), chromium: z.literal(true).optional() }),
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
    isolatedProfile: z.literal(true).optional(),
    append: z.literal(true).optional(),
    title: label.refine((v) => v.length <= 100).optional(),
    scope: label.optional(),
    role: z.enum(desktopLocatorKinds),
    label,
    steps: z.array(desktopStepSchema).min(1).max(200).optional(),
    physicalInput: z.literal(true).optional(),
  })
  .refine(
    (test) => Boolean(test.physicalInput) === requiresPointer(test.steps ?? []),
    "Confirm physical input for coordinate clicks and drags.",
  )
  .refine(
    ({ steps = [] }) =>
      steps.every((step, index) => {
        const next = steps[index + 1];
        return (
          step.kind !== "browser" || !next || (next.kind === "check" && next.state !== "hidden")
        );
      }),
    "Confirm sign-in with a visible desktop check before continuing.",
  );
export type MacTest = z.output<typeof macTestSchema>;
export function requiresPointer(steps: readonly (DesktopStep | { kind: "gap" })[]) {
  return steps.some((s) => s.kind === "drag" || (s.kind === "click" && s.target.by === "point"));
}
export function supportsDesktopCua(test: MacTest) {
  return (
    !test.isolatedProfile &&
    !test.steps?.some((step) => step.kind === "drag" || step.kind === "browser")
  );
}
