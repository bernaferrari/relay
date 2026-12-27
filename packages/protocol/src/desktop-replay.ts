import { recordedCursorChat, recordedChatTest, recordedChatCua } from "./desktop-chat.js";
export { recordedCursorChat } from "./desktop-chat.js";
import { macTestSchema, type DesktopStep, type MacTest } from "./desktop-recording.js";

const quote = (value: string) => JSON.stringify(value);
function locator(by: string, label: string) {
  if (by === "id") return "screen.getByTestId(" + quote(label) + ")";
  if (by === "text") return "screen.getByText(" + quote(label) + ")";
  return "screen.getByRole(" + quote(by) + ", " + quote(label) + ")";
}
function statement(step: DesktopStep) {
  switch (step.kind) {
    case "click": {
      const t = step.target;
      return t.by === "point"
        ? "screen.tapAt({ x: " + t.x + ", y: " + t.y + " })"
        : locator(t.by, t.label) + ".tap()";
    }
    case "press":
      return "desktop.keyboard.press(" + quote(step.key) + ")";
    case "input":
      return "desktop.keyboard.type(" + quote(step.text) + ")";
    case "scroll":
      return "screen.swipe({ direction: " + quote(step.direction) + " })";
  }
}

export function desktopTestSource(raw: MacTest) {
  const test = macTestSchema.parse(raw);
  const chat = recordedCursorChat(test);
  if (chat) return recordedChatTest(chat);
  const { role, label, steps = [] } = test;
  const title = steps.length
    ? "Verify " + label + " after recorded actions"
    : "Shows " + label + " on launch";
  const keyboard = steps.some((step) => step.kind === "input" || step.kind === "press");
  return [
    'import { test } from "@e2e-dev/desktop";',
    'import { expect } from "e2e";',
    "",
    "test(" + quote(title) + ", async ({ app, screen" + (keyboard ? ", desktop" : "") + " }) => {",
    "  await app.open();",
    ...steps.map((step) => "  await " + statement(step) + ";"),
    "  await expect(" + locator(role, label) + ").toBeVisible();",
    "});",
    "",
  ].join("\n");
}

const cuaKeys = {
  Enter: "Return",
  Tab: "Tab",
  "Shift+Tab": "shift+Tab",
  Escape: "Escape",
  "Meta+a": "super+a",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
} as const;

// The app's numeric AX indices are valid only for the current observation.
// Never guess between controls, interpolate unquoted labels, or persist indices.
export function desktopCuaBlocks(raw: MacTest) {
  const test = macTestSchema.parse(raw);
  const chat = recordedCursorChat(test);
  if (chat) return recordedChatCua(chat);
  const { app, steps = [], role, label } = test;
  const blocks = ["var relayApp = await cua.getApp(" + quote(app) + ");"];
  const points = steps.some((s) => s.kind === "click" && s.target.by === "point");
  const setup = [
    "var relayControls = (() => {",
    "  const app = relayApp;",
    String.raw`  const tree = () => app.getAXState({ disableDiffing: true, emit: false });
  const find = async (by, label, recordedRole) => {
    const role = ({ textbox: "text field", checkbox: "check box", radio: "radio button", combobox: "combo box", menuitem: "menu item" })[by] ?? by;
    const compact = [];
    const matches = (await tree()).split("\n").flatMap(line => {
      const row = /^\s*(\d+) (.+)$/.exec(line);
      if (!row) return [];
      const body = row[2].replace(/^pop up button /, "button ").replace(/^text (?:entry )?area /, "text field ");
      const parts = body.replace(/^(text field|combo box|button|check box|radio button) \([^)]*\) /, "$1 ").split(", ");
      const exact = (key) => parts.includes(key + ": " + label) || parts[0].endsWith(" " + key + ": " + label);
      if (by === "id") {
        // CUA collapses a repeated ID and name into e.g. "button Add".
        if (recordedRole && body === recordedRole + " " + label) compact.push(Number(row[1]));
        return exact("ID") ? [Number(row[1])] : [];
      }
      if (!body.startsWith(role + " ")) return [];
      return body === role + " " + label || parts[0] === role + " " + label || exact("Description") || (by === "text" && exact("Value")) ? [Number(row[1])] : [];
    });
    if (!matches.length) matches.push(...compact);
    if (matches.length !== 1) throw new Error("Expected one " + by + " named " + label + ", found " + matches.length);
    return matches[0];
  };`,
    ...(points
      ? [
          String.raw`  const point = async ({x, y, width, height}) => {
    const bytes = await app.getScreenshot({emit: false});
    const png = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const scale = png.getUint32(16) / width;
    if (png.getUint32(0) !== 0x89504e47 || ![1, 2].includes(scale) || png.getUint32(20) !== height * scale)
      throw new Error("Window size changed. Check the recorded point.");
    await app.click([x * scale, y * scale]);
  };`,
        ]
      : []),
    "  return { app, tree, find" + (points ? ", point" : "") + " };",
    "})();",
  ].join("\n");
  const groups: DesktopStep[][] = [];
  let group: DesktopStep[] = [];
  for (const step of steps) {
    if (group.length === 3 || step.kind === "input") group = [];
    if (!group.length) groups.push(group);
    group.push(step);
    if (step.kind === "input") group = [];
  }
  if (!groups.length || steps.at(-1)?.kind === "input") groups.push([]);
  groups.forEach((actions, index) => {
    blocks.push(
      [
        ...(index === 0 ? [setup] : []),
        "{",
        "  const { app, tree, find" + (points ? ", point" : "") + " } = relayControls;",
        ...actions.map((step) => {
          switch (step.kind) {
            case "click":
              return step.target.by === "point"
                ? "  await point(" + JSON.stringify(step.target) + ");"
                : "  await app.click(await find(" +
                    quote(step.target.by) +
                    ", " +
                    quote(step.target.label) +
                    (step.target.by === "id" && step.target.role
                      ? ", " + quote(step.target.role)
                      : "") +
                    "));";
            case "press":
              return "  await app.pressKey(" + quote(cuaKeys[step.key]) + ");";
            case "input":
              return (
                String.raw`  if (!(await tree()).split("\n").some(line => /^The focused UI element is \d+ text (field|area|entry area)\b/i.test(line) && !/secure|password/i.test(line))) throw new Error("Check the focused text field.");` +
                "\n  await app.typeText(" +
                quote(step.text) +
                ");"
              );
            case "scroll":
              return (
                '  { const areas = [...(await tree()).matchAll(/^\\s*(\\d+) scroll area\\b/gm)]; if (areas.length !== 1) throw new Error("Choose one scroll area."); await app.scroll(Number(areas[0][1]), ' +
                quote(step.direction) +
                ", 1); }"
              );
          }
        }),
        ...(index === groups.length - 1
          ? ["  await find(" + quote(role) + ", " + quote(label) + ");"]
          : []),
        "  await app.getAXState({disableDiffing: true});",
        "}",
      ].join("\n"),
    );
  });
  return blocks;
}

export function desktopCuaSource(raw: MacTest) {
  return [
    "// Run one block per call in the same macOS CUA session.",
    "// Check the current window and result before continuing.",
    ...desktopCuaBlocks(raw).map((block, index) => "\n// Block " + (index + 1) + "\n" + block),
    "",
  ].join("\n");
}
