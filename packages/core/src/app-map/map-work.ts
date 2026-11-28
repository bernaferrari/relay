import type {
  AppMap,
  AppMapCombine,
  AppMapCompiledTest,
  AppMapScenarioTest,
  RecipeStep,
} from "@relay/protocol";
import { compileAppMapScenarioTest } from "./app-map-test-compiler.js";
import type { AppMapTestCompileOptions } from "./app-map-test-compiler.js";
export { AppMapTestCompileError } from "./app-map-test-compiler.js";
export type { AppMapTestCompileOptions } from "./app-map-test-compiler.js";
import { compileOptionsForVisualSurface } from "../combine/combine-visual-surface.js";
import type { Recipe } from "../recipe/recipes.js";
import {
  assessSequentialStartingState,
  throwIfUnsafeStartingState,
} from "./starting-state-routines.js";

/** Compile the only supported Test contract: graph-native scenario intent. */
export function compileAppMapTest(
  map: AppMap,
  test: AppMapScenarioTest,
  options: AppMapTestCompileOptions = {},
): { root: Recipe; graph: Record<string, Recipe>; plan: AppMapCompiledTest } {
  return compileAppMapScenarioTest(map, test, options);
}

/** Compile a matrix's Tests in their saved order. Variables are applied by the
 * matrix runner; each Test remains an independently inspectable module. */
export function compileAppMapCombine(
  map: AppMap,
  combine: AppMapCombine,
  options: AppMapTestCompileOptions = {},
): { root: Recipe; graph: Record<string, Recipe> } {
  if (!combine.testIds.length) throw new Error("Combination needs at least one test");
  throwIfUnsafeStartingState(assessSequentialStartingState(map, combine.testIds));
  const graph: Record<string, Recipe> = {};
  const modules: RecipeStep[] = [];
  for (const testId of combine.testIds) {
    const test = map.tests?.[testId];
    if (!test) throw new Error(`Test ${testId} is missing`);
    if (test.stubs?.length) {
      throw new Error(
        `Network stubs in ${test.name} cannot be scoped inside a combined test; run it individually`,
      );
    }
    const effectiveTest = {
      ...test,
      ...(combine.captures?.[testId] ? { capture: combine.captures[testId] } : {}),
    };
    const compiled = compileAppMapTest(
      map,
      effectiveTest,
      compileOptionsForVisualSurface(effectiveTest, options),
    );
    Object.assign(graph, compiled.graph);
    modules.push({
      id: `relay-check-${testId}`,
      kind: "module",
      recipeId: compiled.root.id,
      check: { id: testId, title: test.name },
    });
  }
  const root: Recipe = {
    id: `combine-${combine.id}`,
    title: combine.name,
    source: "custom",
    steps: modules,
    createdAt: map.updatedAt,
    updatedAt: map.updatedAt,
  };
  graph[root.id] = root;
  return { root, graph };
}
