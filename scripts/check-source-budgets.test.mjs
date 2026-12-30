import { evaluateModuleStructure } from "./check-module-structure.mjs";
import assert from "node:assert/strict";
import test from "node:test";
import {
  COMPONENT_SOURCE_LIMIT,
  DEFAULT_SOURCE_LIMIT,
  SCRIPT_SOURCE_LIMIT,
  evaluateProductDocumentBoundaries,
  evaluateSourceBudgets,
  sourceLineCount,
} from "./check-source-budgets.mjs";

test("counts source lines without treating the final newline as a module", () => {
  assert.equal(sourceLineCount("one\ntwo\n"), 2);
  assert.equal(sourceLineCount(""), 0);
});

test("renderer observation sessions cannot become a second editable graph", () => {
  assert.deepEqual(
    evaluateProductDocumentBoundaries([
      {
        path: "packages/app/src/data/parallel-import.ts",
        lines: 3,
        source:
          "import type { DiscoverySession } from '@relay/protocol';\nimport type { CanvasGraph } from './canvas';\nexport function importDiscoveryAppMap() {}",
      },
    ]),
    [
      "packages/app/src/data/parallel-import.ts mixes observation-session and App Map document types; project observations through a core review proposal instead.",
      "packages/app/src/data/parallel-import.ts recreates the removed Discovery-to-canvas authoring path; App Map is the only editable document.",
    ],
  );
  assert.deepEqual(
    evaluateProductDocumentBoundaries([
      {
        path: "packages/app/src/components/fixture-results.tsx",
        lines: 1,
        source: "import type { FixtureSession } from '@relay/protocol';",
      },
      {
        path: "packages/core/src/app-map/observation-proposal.ts",
        lines: 1,
        source: "import type { DiscoverySession, AppMap } from '@relay/protocol';",
      },
    ]),
    [],
  );
});

test("rejects new component, source, and script monoliths at their respective limits", () => {
  assert.deepEqual(
    evaluateSourceBudgets(
      [
        { path: "packages/app/src/components/new-panel.tsx", lines: COMPONENT_SOURCE_LIMIT + 1 },
        { path: "packages/app/src/layout/new-shell.tsx", lines: COMPONENT_SOURCE_LIMIT + 1 },
        { path: "packages/core/src/new-domain.ts", lines: DEFAULT_SOURCE_LIMIT + 1 },
        { path: "scripts/new-tool.mjs", lines: SCRIPT_SOURCE_LIMIT + 1 },
        { path: "packages/app/scripts/new-tool.mts", lines: SCRIPT_SOURCE_LIMIT + 1 },
      ],
      {},
    ),
    [
      `packages/app/src/components/new-panel.tsx has ${COMPONENT_SOURCE_LIMIT + 1} lines; split it below the ${COMPONENT_SOURCE_LIMIT}-line component limit.`,
      `packages/app/src/layout/new-shell.tsx has ${COMPONENT_SOURCE_LIMIT + 1} lines; split it below the ${COMPONENT_SOURCE_LIMIT}-line component limit.`,
      `packages/core/src/new-domain.ts has ${DEFAULT_SOURCE_LIMIT + 1} lines; split it below the ${DEFAULT_SOURCE_LIMIT}-line source limit.`,
      `scripts/new-tool.mjs has ${SCRIPT_SOURCE_LIMIT + 1} lines; split it below the ${SCRIPT_SOURCE_LIMIT}-line script module limit.`,
      `packages/app/scripts/new-tool.mts has ${SCRIPT_SOURCE_LIMIT + 1} lines; split it below the ${SCRIPT_SOURCE_LIMIT}-line script module limit.`,
    ],
  );
});

test("grandfathered modules can neither grow nor shrink without ratcheting the ceiling", () => {
  const path = "packages/core/src/legacy.ts";
  assert.equal(evaluateSourceBudgets([{ path, lines: 1_000 }], { [path]: 1_000 }).length, 0);
  assert.match(
    evaluateSourceBudgets([{ path, lines: 1_001 }], { [path]: 1_000 })[0] ?? "",
    /grew/u,
  );
  assert.match(
    evaluateSourceBudgets([{ path, lines: 999 }], { [path]: 1_000 })[0] ?? "",
    /lower its grandfathered ceiling/u,
  );
});

test("stale exceptions are removed once their file or exceptional size disappears", () => {
  const path = "packages/app/src/components/old-panel.tsx";
  assert.deepEqual(evaluateSourceBudgets([], { [path]: 800 }), [
    `${path} no longer exists; remove its grandfathered exception.`,
  ]);
  assert.match(
    evaluateSourceBudgets([{ path, lines: COMPONENT_SOURCE_LIMIT }], { [path]: 800 }).join(" "),
    /remove its grandfathered exception/u,
  );
});

test("follows runtime imports and re-exports across TS files, ignoring type-only edges", () => {
  const a = { path: "src/a.ts", source: "import { type Shape, run } from './b.js';" };
  const b = { path: "src/b.tsx", source: "export * from './lib';" };
  const c = {
    path: "src/lib/index.ts",
    source: "export type { Shape } from '../a.js'; import {type Other} from '../a.js';",
  };
  assert.deepEqual(evaluateModuleStructure([a, b, c]), []);
  assert.deepEqual(evaluateModuleStructure([a, b, { ...c, source: "import '../a.js';" }]), [
    "Circular import: src/a.ts → src/b.tsx → src/lib/index.ts → src/a.ts",
  ]);
});

test("measures function spans and counts each callback’s decisions independently", () => {
  const analyze = (source) => evaluateModuleStructure([{ path: "src/a.ts", source }]);
  const decisions = "if (ok) doWork();";
  assert.deepEqual(
    analyze(`function run(){${decisions.repeat(79)} return () => {${decisions.repeat(79)}};}`),
    [],
  );
  assert.match(
    analyze(`const fn = () => {${decisions.repeat(80)}}`)[0],
    /1 line with 80 decisions/,
  );
  assert.deepEqual(analyze(`function run(){${"\n".repeat(498)}}`), []);
  assert.match(analyze(`function run(){${"\n".repeat(499)}}`)[0], /500 lines with 0 decisions/);
});
