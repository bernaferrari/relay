import type { SemanticNode } from "e2e/engine";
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

export function projectControls(
  nodes: Control[],
  bundleId: string,
  reviewed?: { message: string; reply: string },
) {
  const allowed = (text: string) =>
    reviewed ? text === reviewed.message || text === reviewed.reply : testText.test(text);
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
    else if (!labels.has(name) && !(role === "text" && allowed(name))) continue;
    if (!role) continue;
    const value = role === "textbox" ? node.value || "" : undefined;
    const id = JSON.stringify([node.index, role, name]);
    const control: Node = {
      ref: { id, revision: "" },
      role,
      name,
      rect: node.rect && { ...node.rect, x: node.rect.x - frame.x, y: node.rect.y - frame.y },
      text: role === "text" ? name : undefined,
      value: value && !allowed(value) ? "[occupied]" : value,
      states: { disabled: node.enabled === false, hidden: !node.hittable },
      children: [],
    };
    parent.children.push(control);
    parents.set(node.index, control);
    controls.set(id, control);
  }
  return { root, controls, frame };
}
