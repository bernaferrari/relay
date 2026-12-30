import { posix } from "node:path";
import { parseSync } from "vite";

const maxLines = 499;
const maxDecisions = 79;
const functions = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const decisions = new Set([
  "IfStatement",
  "SwitchCase",
  "ConditionalExpression",
  "CatchClause",
  "ForStatement",
  "ForInStatement",
  "ForOfStatement",
  "WhileStatement",
  "DoWhileStatement",
]);

// Measure each function's own branches. A callback has its own decision budget,
// but a long chain of nested callbacks still counts towards the parent's span.
function inspectFunctions(node, current, spans) {
  if (!node?.type) return;
  if (functions.has(node.type) && node.body) {
    current = { start: node.start, end: node.end, decisions: 0 };
    spans.push(current);
  }
  if (current && decisions.has(node.type)) current.decisions++;
  for (const child of Object.values(node)) {
    if (Array.isArray(child)) {
      for (const item of child) if (item?.type) inspectFunctions(item, current, spans);
    } else if (child?.type) inspectFunctions(child, current, spans);
  }
}

function relativeDependency(path, statement, paths) {
  const specifier = statement.source?.value;
  if (
    !specifier?.startsWith(".") ||
    statement.importKind === "type" ||
    statement.exportKind === "type"
  )
    return;
  if (
    statement.specifiers?.length &&
    statement.specifiers.every((item) => item.importKind === "type" || item.exportKind === "type")
  )
    return;
  const resolved = posix.join(posix.dirname(path), specifier);
  const base = resolved.replace(/\.m?js$/u, "");
  return [
    resolved,
    base + ".ts",
    base + ".tsx",
    base + ".mts",
    base + ".js",
    base + ".mjs",
    base + "/index.ts",
    base + "/index.tsx",
    base + "/index.js",
  ].find((candidate) => paths.has(candidate));
}

function findCycles(graph) {
  const finished = new Set();
  const stack = [];
  const active = new Set();
  const violations = [];
  function visit(path) {
    if (finished.has(path)) return;
    if (active.has(path)) {
      violations.push(
        "Circular import: " + [...stack.slice(stack.indexOf(path)), path].join(" → "),
      );
      return;
    }
    active.add(path);
    stack.push(path);
    for (const dependency of graph.get(path)) visit(dependency);
    stack.pop();
    active.delete(path);
    finished.add(path);
  }
  for (const path of graph.keys()) visit(path);
  return violations;
}

export function evaluateModuleStructure(entries) {
  const paths = new Set(entries.map(({ path }) => path));
  const graph = new Map();
  const violations = [];
  for (const { path, source } of entries) {
    const { program, errors } = parseSync(path, source);
    if (errors.length) throw new Error(path + " could not be analyzed: " + errors[0].message);
    graph.set(
      path,
      new Set(program.body.map((node) => relativeDependency(path, node, paths)).filter(Boolean)),
    );
    const spans = [];
    inspectFunctions(program, undefined, spans);
    for (const span of spans) {
      const lines = source.slice(span.start, span.end).split("\n").length;
      if (lines <= maxLines && span.decisions <= maxDecisions) continue;
      const line = source.slice(0, span.start).split("\n").length;
      violations.push(
        `${path}:${line} spans ${lines} ${lines === 1 ? "line" : "lines"} with ${span.decisions} decisions. Limits are ${maxLines} lines and ${maxDecisions} decisions per function.`,
      );
    }
  }
  return [...violations, ...findCycles(graph)];
}
