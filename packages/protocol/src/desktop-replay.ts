import { macTestSchema, type DesktopStep, type MacTest } from "./desktop-recording.js";
export { desktopCuaBlocks, desktopCuaSource } from "./desktop-cua.js";
export { supportsDesktopCua } from "./desktop-recording.js";

const quote = (value: string) => JSON.stringify(value);
function locator(by: string, label: string, scope?: string): string {
  const root = scope ? locator("group", scope) : "screen";
  if (by === "id") return root + ".getByTestId(" + quote(label) + ")";
  if (by === "text") return root + ".getByText(" + quote(label) + ", { exact: true })";
  return root + ".getByRole(" + quote(by) + ", " + quote(label) + ", { exact: true })";
}

type Check = Extract<DesktopStep, { kind: "check" }>;
function check(step: Check) {
  const { scope, role, label, timeoutMs, state } = step;
  const timeout = timeoutMs ? "{ timeout: " + timeoutMs + " }" : "";
  const assert = (target: string, hidden = false) =>
    "await expect(" +
    target +
    ")." +
    (hidden ? "toBeHidden" : "toBeVisible") +
    "(" +
    timeout +
    ");";
  return [
    // A missing group is never evidence that a child has disappeared.
    ...(scope ? [assert(locator("group", scope))] : []),
    assert(locator(role, label, scope), state === "hidden"),
  ];
}
function statements(step: DesktopStep) {
  switch (step.kind) {
    case "click": {
      const t = step.target;
      if (t.by === "point")
        return [
          "await pointer.click(" +
            JSON.stringify({ x: t.x, y: t.y, width: t.width, height: t.height }) +
            ");",
        ];
      const target = locator(t.by, t.label);
      return ["await " + target + ".tap();"];
    }
    case "press":
      return ["await desktop.keyboard.press(" + quote(step.key) + ");"];
    case "input":
      return ["await desktop.keyboard.type(" + quote(step.text) + ");"];
    case "scroll":
      return ["await screen.swipe({ direction: " + quote(step.direction) + " });"];
    case "check":
      return check(step);
    case "drag":
      return [
        "await pointer.drag(" +
          JSON.stringify({ width: step.width, height: step.height, path: step.path }) +
          ");",
      ];
    case "browser":
      return [
        "await approveDesktopSignIn(" +
          JSON.stringify({
            origin: step.origin,
            approveButton: step.approveButton,
            confirmationText: step.confirmationText,
            timeoutMs: step.timeoutMs,
          }) +
          ");",
      ];
  }
}

export function desktopTestSource(raw: MacTest) {
  const { role, label, title, scope, physicalInput, steps = [] } = macTestSchema.parse(raw);
  const name =
    title ??
    (steps.length
      ? "Verify " + label + " after recorded actions"
      : "Shows " + label + " on launch");
  const lines: string[] = [];
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index]!;
    const next = steps[index + 1];
    if (step.kind === "click" && next?.kind === "input") {
      const t = step.target;
      if (t.by === "textbox" || (t.by === "id" && t.role === "textbox")) {
        const target = locator(t.by, t.label);
        // Resolve the same field before and after filling. Never replace a draft.
        lines.push(
          "await expect(" + target + ').toHaveValue("");',
          "await " + target + ".fill(" + quote(next.text) + ");",
          "await expect(" + target + ").toHaveValue(" + quote(next.text) + ");",
        );
        index++;
        continue;
      }
    }
    const body = statements(step);
    if (step.kind === "check") {
      lines.push(
        "await test.step(" + quote("Check " + step.label) + ", async () => {",
        ...body.map((line) => "  " + line),
        "});",
      );
    } else lines.push(...body);
  }
  const keyboard = lines.some((line) => line.startsWith("await desktop.keyboard."));
  const fixtures = [
    "app",
    "screen",
    ...(keyboard ? ["desktop"] : []),
    ...(physicalInput ? ["pointer"] : []),
  ];
  return [
    ...(physicalInput
      ? [
          'import { test as base } from "@e2e-dev/desktop";',
          'import type { PointerFixtures } from "../driver/engine.ts";',
        ]
      : ['import { test } from "@e2e-dev/desktop";']),
    ...(steps.some((step) => step.kind === "browser")
      ? ['import { approveDesktopSignIn } from "../driver/browser.ts";']
      : []),
    'import { expect } from "e2e";',
    "",
    ...(physicalInput ? ["const test = base.extend<PointerFixtures>();", ""] : []),
    "test(" + quote(name) + ", async ({ " + fixtures.join(", ") + " }) => {",
    "  await app.open();",
    ...[...lines, ...check({ kind: "check", role, label, scope })].map((line) => "  " + line),
    "});",
    "",
  ].join("\n");
}
