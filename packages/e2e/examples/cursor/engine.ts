import { execFile } from "node:child_process";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { defineEngine, EngineError, resolveExpression, type SemanticNode } from "e2e/engine";

const run = promisify(execFile);
const roles: Record<string, string> = {
  AXButton: "button",
  AXPopUpButton: "button",
  AXTextArea: "textbox",
  AXGroup: "group",
  AXComboBox: "combobox",
  AXStaticText: "text",
  AXMenuItem: "menuitem",
  AXMenu: "menu",
  AXHeading: "heading",
};
export type Control = {
  index: number;
  parentIndex?: number;
  bundleId?: string;
  role: string;
  label?: string;
  value?: string;
  enabled?: boolean;
  hittable?: boolean;
  rect?: SemanticNode["rect"];
};

// Keep existing chat text, account names and workspace paths out of observations and reports.
const labels = new Set([
  "Log In",
  "Sign Up",
  "Your AI engineering teammate.",
  "Sidebar",
  "New Chat",
  "Search",
  "Customize Sidebar",
  "Account menu",
  "Log Out",
  "Chat: New Agent",
  "Chat transcript",
  "You",
  "Agent",
  "Prompt",
  "Send message",
  "Start from scratch",
  "Start from scratch, select project",
  "This Mac, select environment",
  "Cloud, select environment",
  "This Mac",
  "Run on",
  "Copy message",
]);
export const testText =
  /^(?:Desktop message test\. Reply with exactly RELAY_OK_[a-f0-9]{12} and nothing else\. Do not use tools, access files, or make changes\.|RELAY_OK_[a-f0-9]{12})$/;

export function projectControls(nodes: Control[], bundleId: string) {
  type Node = SemanticNode & { children: Node[] };
  const root: Node = { ref: { id: "root", revision: "" }, role: "window", children: [] };
  const windows = nodes.filter((n) => n.role === "AXWindow" && n.bundleId === bundleId);
  const frame = windows[0]?.rect;
  if (windows.length !== 1 || !frame) throw new Error("Open exactly one Cursor window.");
  const parents = new Map<number, Node>();
  const controls = new Map<string, Node>();
  for (const node of nodes) {
    if (node.bundleId !== bundleId) continue;
    const parent = parents.get(node.parentIndex ?? -1) ?? root;
    parents.set(node.index, parent);
    const role = roles[node.role];
    let name = node.label ?? "";
    if (node.role === "AXPopUpButton" && parent.name === "Sidebar" && name !== "Customize Sidebar")
      name = "Account";
    else if (
      role === "combobox" &&
      name.endsWith(", select project") &&
      !name.startsWith("Start from scratch,")
    )
      name = "Select project";
    else if (!labels.has(name) && !(role === "text" && testText.test(name))) continue;
    if (!role) continue;
    const value = role === "textbox" ? node.value || "" : undefined;
    const id = JSON.stringify([node.index, role, name]);
    const control: Node = {
      ref: { id, revision: "" },
      role,
      name,
      rect: node.rect && { ...node.rect, x: node.rect.x - frame.x, y: node.rect.y - frame.y },
      text: role === "text" ? name : undefined,
      value: value && !testText.test(value) ? "[occupied]" : value,
      states: { disabled: node.enabled === false, hidden: !node.hittable },
      children: [],
    };
    parent.children.push(control);
    parents.set(node.index, control);
    controls.set(id, control);
  }
  return { root, controls, frame };
}

export function cursorEngine(interactive = false) {
  let binary: string;
  let bundleId: string;
  async function call(command: string, signal: AbortSignal, args: string[] = []) {
    try {
      const { stdout } = await run(
        binary,
        [command, "--surface", "app", "--bundle-id", bundleId, ...args],
        { signal, timeout: 15_000, maxBuffer: 8 * 1024 * 1024 },
      );
      const result = JSON.parse(stdout);
      if (!result.ok) throw new Error();
      return result.data;
    } catch {
      throw new Error(
        `Cursor ${command} failed. Check the running app and Accessibility permission.`,
      );
    }
  }
  async function read(signal: AbortSignal) {
    const data = await call("snapshot", signal);
    return projectControls(data.nodes, bundleId);
  }
  return defineEngine({
    name: "cursor-ax",
    version: "1.0.0",
    spiVersion: 1,
    platform: "macos",
    async init(info) {
      if (!info.app.bundleId) throw new Error("Cursor needs an app bundle ID.");
      bundleId = info.app.bundleId;
      const args = [
        "build",
        "--package-path",
        resolve("../../../../vendor/agent-device/packages/platform-macos/macos-helper"),
        "--scratch-path",
        resolve("../cursor/.relay/swift"),
        "-c",
        "release",
      ];
      await run("swift", args, { signal: info.signal, timeout: 90_000 });
      const { stdout } = await run("swift", [...args, "--show-bin-path"]);
      binary = resolve(stdout.trim(), "agent-device-macos-helper");
      if (interactive) {
        await read(info.signal);
        await run("open", ["-b", bundleId], { signal: info.signal });
      }
    },
    async observe({ signal }) {
      const { root, frame } = await read(signal);
      return { root, viewport: { width: frame.width, height: frame.height } };
    },
    async locate(expression, { signal }) {
      const { root } = await read(signal);
      return resolveExpression(expression, [root]);
    },
    ...(interactive && {
      actions: ["tap", "fill"] as const,
      async perform(ref, action, { signal }) {
        if (action.kind !== "tap" && action.kind !== "fill")
          throw new EngineError("UNSUPPORTED_CAPABILITY", "Unsupported Cursor action", {
            retryable: false,
          });
        const { controls, frame } = await read(signal);
        const node = controls.get(ref.id);
        if (!node)
          throw new EngineError("NODE_STALE", "Cursor control changed", { retryable: true });
        if (!node.rect || node.states?.disabled || node.states?.hidden)
          throw new EngineError("NOT_ACTIONABLE", "Cursor control unavailable", {
            retryable: true,
          });
        if (node.name === "Log Out") throw new Error("The account check is read-only.");
        const { x, y, width, height } = node.rect;
        const point = [
          "--x",
          String(frame.x + x + width / 2),
          "--y",
          String(frame.y + y + height / 2),
        ];
        if (action.kind === "fill") {
          if (node.name !== "Prompt" || node.value !== "" || !testText.test(action.value))
            throw new Error("Expected an empty Cursor prompt and test message");
          await call("fill", signal, [...point, "--text", action.value]);
        } else if (node.role === "combobox" || node.name === "This Mac") {
          const picker =
            node.role === "combobox"
              ? ["AXComboBox", ", select project"]
              : ["AXMenuItem", "This Mac"];
          try {
            await run(
              "swift",
              ["../cursor/press-picker.swift", bundleId, point[1], point[3], ...picker],
              { signal },
            );
          } catch (error) {
            const code = (error as { code?: number }).code;
            if (code === 4 || code === 2)
              throw new EngineError("NODE_STALE", "Cursor picker moved", { retryable: true });
            throw new Error("Could not activate the Cursor picker.", { cause: error });
          }
        } else await call("press", signal, point);
      },
    }),
  });
}
