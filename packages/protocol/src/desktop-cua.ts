import {
  macTestSchema,
  supportsDesktopCua,
  type DesktopStep,
  type MacTest,
} from "./desktop-recording.js";
const quote = (value: string) => JSON.stringify(value);
const cuaKeys = {
  Enter: "Return",
  Tab: "Tab",
  "Shift+Tab": "shift+Tab",
  Escape: "Escape",
  "Meta+a": "super+a",
  "Meta+f": "super+f",
  "Meta+k": "super+k",
  "Meta+,": "super+,",
  "Meta+Shift+p": "super+shift+p",
  "Meta+Enter": "super+Return",
  "Shift+Enter": "shift+Return",
  Space: "Space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
} as const;

// The app's numeric AX indices are valid only for the current observation.
// Never guess between controls, interpolate unquoted labels, or persist indices.
export function desktopCuaBlocks(raw: MacTest) {
  const test = macTestSchema.parse(raw);
  if (test.isolatedProfile) throw new Error("Run this test with E2E to isolate the app profile.");
  if (!supportsDesktopCua(test)) throw new Error("Run drags and browser approvals with E2E.");
  const { app, steps = [], role, label } = test;
  const blocks = ["var relayApp = await cua.getApp(" + quote(app) + ");"];
  const points = steps.some((s) => s.kind === "click" && s.target.by === "point");
  const setup = [
    "var relayControls = (() => {",
    "  const app = relayApp;",
    String.raw`  const tree = () => app.getAXState({ disableDiffing: true, emit: false });
  const find = async (by, label, recordedRole, scope, hidden, assertion = false) => {
    let rows = (await tree()).split("\n");
    if (scope) {
      const group = rows.filter(line => line.trim().replace(/^\d+ (?:container|group) /, "") === scope);
      if (group.length !== 1) throw Error("Expected one group named " + scope);
      const depth = group[0].search(/\S/);
      rows = rows.slice(rows.indexOf(group[0]) + 1);
      const end = rows.findIndex(row => row.search(/\S/) <= depth);
      if (end >= 0) rows = rows.slice(0, end);
    }
    const role = ({ textbox: "text field", checkbox: "check box", radio: "radio button", combobox: "combo box", menuitem: "menu item" })[by] ?? by;
    const compact = [];
    const matches = rows.flatMap(line => {
      const row = /^\s*(\d+) (.+)$/.exec(line);
      if (!row) return [];
      const body = row[2].replace(/^container /, "group ").replace(/^pop up button /, "button ").replace(/^text (?:entry )?area /, "text field ");
      const parts = body.replace(/^(text field|combo box|button|check box|radio button) \([^)]*\) /, "$1 ").split(/, (?=[A-Z][\w ]*: )/);
      const exact = (key) => parts.includes(key + ": " + label) || parts[0].endsWith(" " + key + ": " + label);
      if (by === "id") {
        // CUA collapses a repeated ID and name into e.g. "button Add".
        if (recordedRole && body === recordedRole + " " + label) compact.push(Number(row[1]));
        return exact("ID") ? [Number(row[1])] : [];
      }
      // CUA can omit the role on a checked menu row. Never click an untyped row.
      if (assertion && by === "menuitem" && (body === label + ", Value: 0" || body === label + ", Value: 1"))
        return [Number(row[1])];
      if (!body.startsWith(role + " ")) return [];
      return body === role + " " + label || parts[0] === role + " " + label || exact("Description") || (by === "text" && exact("Value")) ? [Number(row[1])] : [];
    });
    if (!matches.length) matches.push(...compact);
    if (hidden && !matches.length) return;
    if (hidden) throw Error("Expected " + label + " to be hidden.");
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
    if (group.length === 3 || step.kind === "input" || step.kind === "check") group = [];
    if (!group.length) groups.push(group);
    group.push(step);
    if (step.kind === "input" || step.kind === "check") group = [];
  }
  // A pending final assertion must be repeatable without resubmitting any input.
  groups.push([]);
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
            case "check":
              return (
                "  await find(" +
                quote(step.role) +
                ", " +
                quote(step.label) +
                ", undefined, " +
                JSON.stringify(step.scope ?? null) +
                ", " +
                (step.state === "hidden") +
                ", true);"
              );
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
          ? [
              "  await find(" +
                quote(role) +
                ", " +
                quote(label) +
                ", undefined, " +
                JSON.stringify(test.scope ?? null) +
                ", false, true);",
            ]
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
    "// Checks read the current state. Repeat only the last block if the result is pending.",
    "// Check the current window and result before continuing.",
    ...desktopCuaBlocks(raw).map((block, index) => "\n// Block " + (index + 1) + "\n" + block),
    "",
  ].join("\n");
}
