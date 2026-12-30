import type { DesktopObservation, E2EExecution } from "@relay/protocol";
export type EvidenceSummary = Pick<
  NonNullable<E2EExecution["caseHistory"]>[number],
  "build" | "platform" | "initialState" | "finding"
>;
export type FlowStatus =
  | "passed"
  | "failed"
  | "planned"
  | "skipped"
  | "incomplete"
  | "blocked"
  | "running"
  | "flaky"
  | "cancelled";
export type Observation = {
  offsetMs?: number;
  label: string;
  status: FlowStatus;
  durationMs?: number;
};
export type FlowStep = Observation & {
  startedAt?: number;
  key?: string;
  from?: string;
  to?: string;
  check?: string;
  actions?: Observation[];
  actionsTruncated?: boolean;
  frame?: string;
};
export type FlowCase = EvidenceSummary & {
  observation?: DesktopObservation;
  id: string;
  title: string;
  group: string;
  target: string;
  status: FlowStatus;
  durationMs?: number;
  steps: FlowStep[];
  executions?: number;
  finishedAt?: number;
  truncated?: boolean;
  mismatch?: boolean;
  unbound?: boolean;
  runId?: string;
};

export const statusNames: Record<FlowStatus, string> = {
  passed: "Passed",
  failed: "Failed",
  planned: "Not run",
  skipped: "Skipped",
  incomplete: "Incomplete",
  blocked: "Blocked",
  running: "Running",
  flaky: "Flaky",
  cancelled: "Cancelled",
};

export function attention(status: FlowStatus) {
  return ["failed", "incomplete", "blocked", "flaky", "cancelled"].includes(status);
}
export function duration(ms: number | undefined) {
  if (ms === undefined) return "";
  if (ms < 1000) return Math.round(ms) + " ms";
  if (ms >= 60000) return Math.floor(ms / 60000) + "m " + Math.floor((ms % 60000) / 1000) + "s";
  return (ms / 1000).toFixed(ms < 10000 ? 2 : 1) + " s";
}

export function aggregate(list: FlowStatus[]): FlowStatus {
  const states = new Set(list);
  for (const status of [
    "failed",
    "blocked",
    "incomplete",
    "cancelled",
    "flaky",
    "running",
    "planned",
    "skipped",
  ] as const) {
    if (states.has(status)) return status;
  }
  return states.size ? "passed" : "planned";
}

export type View = "tree" | "paths";
export type NodeKind = "root" | "group" | "case" | "step";
export interface Vertex {
  id: string;
  kind: NodeKind;
  title: string;
  parent?: Vertex;
  children: Vertex[];
  tests: FlowCase[];
  depth: number;
  index: number;
  x: number;
  y: number;
  width: number;
  height: number;
  status: FlowStatus;
  scope?: string;
  previews?: { id: string; label: string; frame: string }[];
  incoming?: "top" | "left" | "right";
  outgoing?: "bottom" | "left" | "right";
}

export interface Diagram {
  nodes: Vertex[];
  width: number;
  height: number;
  entryY?: number;
  byCase: Map<string, Vertex>;
}

export function groupCases(cases: FlowCase[]) {
  const groups = new Map<string, FlowCase[]>();
  for (const item of cases) {
    if (!groups.has(item.group)) groups.set(item.group, []);
    groups.get(item.group)!.push(item);
  }
  return groups;
}

// Preserve order and loops by unrolling each path. Only a shared prefix can
// share a vertex. Two "Click" operations without a declared identity never merge.
export function layout(
  name: string,
  cases: FlowCase[],
  view: View,
  scope?: string,
  narrow = false,
): Diagram {
  const nodes: Vertex[] = [];
  const byCase = new Map<string, Vertex>();
  function add(
    id: string,
    kind: NodeKind,
    title: string,
    tests: FlowCase[],
    parent?: Vertex,
    index = -1,
  ) {
    const node: Vertex = {
      id,
      kind,
      title,
      tests,
      parent,
      children: [],
      index,
      depth: parent ? parent.depth + 1 : 0,
      status: "planned",
      x: 0,
      y: 0,
      width: kind === "root" ? 220 : kind === "group" ? 200 : kind === "case" ? 268 : 224,
      height: kind === "root" ? 130 : kind === "group" ? 98 : kind === "case" ? 86 : 116,
    };
    nodes.push(node);
    parent?.children.push(node);
    return node;
  }
  const root = add("root", "root", name, cases);
  root.scope = scope;
  const branches = new Map<Vertex, Map<string, Vertex>>();
  const grouped = groupCases(cases);
  for (const [name, items] of grouped) {
    const base = view === "tree" ? add("group:" + name, "group", name, items, root) : root;
    for (const item of items) {
      let parent = base;
      if (view === "paths") {
        item.steps.forEach((step, index) => {
          const token = JSON.stringify([
            item.target,
            step.key,
            step.key ? null : item.id,
            step.label,
            step.from,
            step.to,
            step.check,
          ]);
          let next = branches.get(parent);
          if (!next) {
            next = new Map();
            branches.set(parent, next);
          }
          let node = next.get(token);
          if (!node) {
            node = add(
              "step:" + JSON.stringify([item.id, index]),
              "step",
              step.label,
              [],
              parent,
              index,
            );
            next.set(token, node);
          }
          node.tests.push(item);
          parent = node;
        });
      }
      const leaf = add("case:" + item.id, "case", item.title, [item], parent);
      byCase.set(item.id, leaf);
    }
  }
  const gap = view === "paths" ? 60 : 88;
  let bottom = 0;
  let right = 0;
  function place(node: Vertex, rowHeight = 116) {
    node.status = aggregate(
      node.tests.map((t) =>
        node.kind === "step" ? (t.steps[node.index]?.status ?? "planned") : t.status,
      ),
    );
    if (node.kind === "step") {
      // Shared paths may contain several attempts. A successful sibling's
      // image must never illustrate a failure that has no capture.
      for (const test of node.tests) {
        const step = test.steps[node.index];
        if (!step?.frame || step.status !== node.status) continue;
        node.previews ??= [];
        node.previews.push({ id: test.id, label: test.title, frame: step.frame });
        if (node.previews.length === 2) break;
      }
      if (node.previews) {
        node.height = 218;
        node.width = 264;
      }
    }
    if (node.parent) node.x = node.parent.x + node.parent.width + gap;
    const first = node.children[0];
    const last = node.children.at(-1);
    if (first && last) {
      // Only the path carrying a screenshot needs a taller lane.
      const height = node.kind === "step" ? Math.max(rowHeight, node.height) : rowHeight;
      for (const child of node.children) place(child, height);
      // Keep the route followed by a majority of tests on one horizontal
      // line. Center balanced forks so neither side looks like the default.
      const main =
        view === "paths" &&
        node.children.find((child) => child.tests.length * 2 > node.tests.length);
      const center = main
        ? main.y + main.height / 2
        : (first.y + first.height / 2 + last.y + last.height / 2) / 2;
      node.y = center - node.height / 2;
    } else {
      const pitch = view === "paths" ? rowHeight + 20 : 98;
      node.y = bottom + (pitch - node.height) / 2;
      bottom += pitch;
    }
    right = Math.max(right, node.x + node.width);
    if (node.kind === "group") bottom += 12;
  }
  place(root);
  if (view === "paths" && cases.length === 1 && (narrow || nodes.length > 3)) {
    return foldPath(nodes, byCase, narrow);
  }
  const min = Math.min(...nodes.map((n) => n.y));
  let height = 0;
  for (const node of nodes) {
    node.y -= min;
    height = Math.max(height, node.y + node.height);
  }
  const entryY = view === "paths" && cases.length > 1 ? root.y + root.height / 2 : undefined;
  return { nodes, width: right, height, byCase, entryY };
}

// A single selected path reads across and then back. Keep steps large enough
// to read and adjacent to their successor even when the test has many steps.
function foldPath(nodes: Vertex[], byCase: Diagram["byCase"], narrow: boolean): Diagram {
  const cols = narrow ? 1 : nodes.length === 4 ? 2 : 3;
  const width = 268 + (cols - 1) * 312;
  const rowHeight = Math.max(...nodes.map((n) => n.height));
  for (const [i, node] of nodes.entries()) {
    const row = Math.floor(i / cols);
    const reverse = row % 2 === 1;
    const col = reverse ? cols - 1 - (i % cols) : i % cols;
    node.x = 134 + col * 312 - node.width / 2;
    node.y = (rowHeight - node.height) / 2 + row * (rowHeight + 56);
    node.incoming = i % cols === 0 ? "top" : reverse ? "right" : "left";
    node.outgoing = (i + 1) % cols === 0 ? "bottom" : reverse ? "left" : "right";
  }
  return {
    nodes,
    byCase,
    width,
    height: rowHeight + (Math.ceil(nodes.length / cols) - 1) * (rowHeight + 56),
  };
}

export function pathFor(node: Vertex) {
  const path: Vertex[] = [];
  for (let n: Vertex | undefined = node; n; n = n.parent) path.unshift(n);
  return path;
}

// A state can occur on multiple branches. Offer navigation to each action
// from that state without drawing an edge that a given test never took.
export function routesFrom(cases: FlowCase[], node: Vertex) {
  if (node.kind !== "step") return [];
  const source = node.tests[0];
  if (!source) return [];
  const destination = source.steps[node.index]?.to;
  if (!destination) return [];
  const options = new Map<string, { item: FlowCase; index: number }>();
  for (const item of cases) {
    if (item.target !== source.target) continue;
    for (const [index, step] of item.steps.entries()) {
      if (!step.key || step.from !== destination) continue;
      const key = JSON.stringify([step.key, step.label, step.to, step.check]);
      // Stay on the current route when a later step already leads there.
      if (!options.has(key) || (item === source && index === node.index + 1))
        options.set(key, { item, index });
    }
  }
  return [...options.values()];
}
export function filterCases(cases: FlowCase[], text: string, filter: string) {
  const query = text.toLocaleLowerCase().trim();
  return cases.filter((c) => {
    if (filter === "attention" ? !attention(c.status) : filter !== "all" && filter !== c.status)
      return false;
    return (
      !query ||
      [
        c.group,
        c.title,
        c.target,
        ...c.steps.flatMap((s) => [s.label, s.from, s.to, s.check]),
      ].some((v) => v?.toLocaleLowerCase().includes(query))
    );
  });
}
