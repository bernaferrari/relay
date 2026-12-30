import type {
  AppMap,
  AppMapCompiledFlow,
  AppMapCompiledTest,
  AppMapScenarioTest,
  AppMapScenarioTestStep,
  AppMapTestCompileDiagnostic,
  AppMapTestStepProvenance,
  RecipeStep,
} from "@relay/protocol";
import { stepRunsFromText } from "@relay/protocol";
import { assertScenarioTest } from "./test-intent-validation.js";
import { compileAppMapRoutine, destEndConnectionsForRequirement } from "./app-map-compiler.js";
import { frozenColdCoverageEffects } from "../campaign/campaign-recovery-effects.js";
import { validateAppMap } from "./validation.js";
import { attachMappedInboundPrelude } from "./app-map-test-inbound-prelude.js";
import {
  assessIntraTestStartingState,
  assessTransitionDeclaredSource,
  throwIfUnsafeStartingState,
  UnsafeStartingStateError,
} from "./starting-state-routines.js";
import type { Recipe } from "../recipe/recipes.js";
import { testWithSelectedRouteVariant } from "./app-map-test-route-variants.js";
import { resolveScenarioTestCompileRoute } from "./app-map-test-compile-route.js";
import { appMapTestReturnRepairEndpoints } from "./app-map-test-return-repair.js";
import { assertionRecipeStep } from "./app-map-test-assertion.js";
import { compiledGraphPlatformBlocker } from "../recipe/recipe-platform-compile.js";
import { parseRecipeNetworkStubs } from "../recipe/recipe-network-stubs.js";
import { AppMapTestCompileError } from "./app-map-test-compile-error.js";
import { compiledTestClaimedAbsentControl } from "./app-map-unrecorded-claimed-control.js";
import {
  asRecipe,
  assertNetworkStubsCompileOnPlatform,
  destEndCaptureScreenshot,
  fail,
  MAX_COMPILED_STEPS,
  recipeId,
  stampDestEndCaptureReviewScreenshots,
  type AppMapTestCompileOptions,
} from "./app-map-test-compile-support.js";
import { compileAppMapTestPlan } from "./app-map-test-plan.js";
import { compileTextStep } from "./compile-text-step.js";
import { testInstructionDisplayTitle } from "../recorded/recorded-control-label.js";
import type { TargetProfile } from "@relay/protocol";
import { createTestCapturePlanner } from "./app-map-test-capture-planner.js";
import { planInstruction, addInstructionRecovery } from "./app-map-test-instruction.js";

export { appMapTestReturnRepairEndpoints } from "./app-map-test-return-repair.js";
export { proposeAppMapTestExecutionSchedule } from "./app-map-test-schedule.js";
export {
  AppMapTestCompileError,
  type AppMapTestCompileErrorCode,
} from "./app-map-test-compile-error.js";

export type { AppMapTestCompileOptions } from "./app-map-test-compile-support.js";

export function compileAppMapScenarioTest(
  map: AppMap,
  authoredTest: AppMapScenarioTest,
  options: AppMapTestCompileOptions = {},
): { root: Recipe; graph: Record<string, Recipe>; plan: AppMapCompiledTest } {
  validateAppMap(map);
  assertScenarioTest(authoredTest, `Test ${authoredTest.id}`);
  assertNetworkStubsCompileOnPlatform(authoredTest, options.runtimeTargetProfile?.platform);
  const resolved = resolveScenarioTestCompileRoute(map, authoredTest, options.runtimeTargetProfile);
  const selectedRouteTargetProfile = resolved.selectedRouteTargetProfile;
  const selectedRouteVariant = resolved.selectedRouteVariant;
  const test = testWithSelectedRouteVariant(resolved.test, selectedRouteVariant);
  assertScenarioTest(test, `Selected Test ${test.id}`);
  // A route variant can select a native target even when the compile call did
  // not explicitly pass a runtime profile. Re-check after route resolution so
  // stubs can never depend on how the native target was discovered.
  assertNetworkStubsCompileOnPlatform(test, selectedRouteTargetProfile?.platform);
  try {
    throwIfUnsafeStartingState([
      ...assessIntraTestStartingState(map, test),
      ...assessTransitionDeclaredSource(map, test),
    ]);
  } catch (error) {
    if (error instanceof UnsafeStartingStateError) {
      throw new AppMapTestCompileError(
        "unsafe-starting-state",
        test.id,
        test.steps[0]?.id ?? test.id,
        error.message,
      );
    }
    throw error;
  }
  if (
    test.organizationId !== map.organizationId ||
    test.projectId !== map.projectId ||
    test.appMapId !== map.id
  ) {
    throw new AppMapTestCompileError(
      "missing-reference",
      test.id,
      test.steps[0]?.id ?? test.id,
      `Test ${test.id} does not belong to App Map ${map.id}`,
    );
  }
  const { graph, rootRecipeId, provenance, omittedSteps, navigationDiagnostics, destEndRecipeIds } =
    compileGraph(map, test, options, selectedRouteTargetProfile);
  const networkStubs = parseRecipeNetworkStubs(test.stubs, `Test ${test.id} stubs`);
  if (networkStubs?.length) graph[rootRecipeId]!.stubs = networkStubs;
  if (options.entryCheckpointScreenId && !graph[rootRecipeId]?.steps.length) {
    throw new AppMapTestCompileError(
      "missing-reference",
      test.id,
      test.steps[0]?.id ?? test.id,
      `Test ${test.name} has no executable path through checkpoint ${options.entryCheckpointScreenId}`,
    );
  }
  if (navigationDiagnostics.length) {
    const first = navigationDiagnostics[0]!;
    throw new AppMapTestCompileError(
      "unresolved-navigation",
      test.id,
      first.testStepId,
      `Test ${test.name} is not ready: ${navigationDiagnostics.length} reviewed return ${navigationDiagnostics.length === 1 ? "transition is" : "transitions are"} missing. ${first.suggestion}`,
      navigationDiagnostics,
    );
  }
  attachMappedInboundPrelude(map, graph, rootRecipeId);

  if (selectedRouteTargetProfile) {
    const platformBlocker = compiledGraphPlatformBlocker(
      graph,
      selectedRouteTargetProfile.platform,
    );
    if (platformBlocker) {
      throw new AppMapTestCompileError(
        "unsupported-platform",
        test.id,
        test.steps[0]?.id ?? test.id,
        platformBlocker.reason,
      );
    }
  }

  const root = graph[rootRecipeId]!;
  const claimedAbsent = compiledTestClaimedAbsentControl(test, graph);
  if (claimedAbsent) {
    throw new AppMapTestCompileError(
      "unresolved-step",
      test.id,
      claimedAbsent.stepId,
      claimedAbsent.reason,
    );
  }
  const plan = compileAppMapTestPlan({
    map,
    authoredTest,
    test,
    selectedRouteVariant,
    selectedRouteTargetProfile,
    runtimeTargetProfile: options.runtimeTargetProfile,
    entryCheckpointScreenId: options.entryCheckpointScreenId,
    startupMode: options.startupMode,
    graph,
    root,
    rootRecipeId,
    provenance,
    destEndRecipeIds,
    omittedSteps,
  });
  return { root, graph, plan };
}

function createTestGraph(map: AppMap, test: AppMapScenarioTest, options: AppMapTestCompileOptions) {
  const compileMap = {
    ...map,
    connections: destEndConnectionsForRequirement(map.connections, test.requirementAction),
  };
  const graph: Record<string, Recipe> = {};
  const provenance: AppMapTestStepProvenance[] = [];
  const destEndRecipeIds = new Set<string>();
  const omittedSteps: NonNullable<AppMapCompiledTest["omittedSteps"]> = [];
  const navigationDiagnostics: AppMapTestCompileDiagnostic[] = [];
  const navigationDiagnosticKeys = new Set<string>();
  const decorateRecipe = createTestCapturePlanner(map, test, options);
  let compiledCount = 0;
  function countSteps(amount: number, step: AppMapScenarioTestStep) {
    compiledCount += amount;
    if (compiledCount > MAX_COMPILED_STEPS) {
      fail("compiled-step-limit", test, step, `Test exceeds ${MAX_COMPILED_STEPS} compiled steps`);
    }
  }
  const importRecipes = (
    step: AppMapScenarioTestStep,
    recipes: Record<
      string,
      { id: string; title: string; description?: string; steps: RecipeStep[] }
    >,
    referencedEntityIds: string | string[],
  ) => {
    const references = Array.isArray(referencedEntityIds)
      ? referencedEntityIds
      : [referencedEntityIds];
    for (const compiled of Object.values(recipes)) {
      graph[compiled.id] = asRecipe(map, compiled);
      for (const [stepIndex, recipeStep] of compiled.steps.entries()) {
        if (recipeStep.kind === "expect-screen" && recipeStep.returnRequirement) {
          const requirement = recipeStep.returnRequirement;
          const repair = appMapTestReturnRepairEndpoints(recipeStep);
          if (repair) {
            // A returnRequirement describes the reviewed forward edge that left
            // the current state. The actual requested return destination is the
            // expectation's screen, which can be an earlier ancestor than that
            // edge's immediate source (for example a repeated state in a check).
            const { sourceScreenId, destinationScreenId } = repair;
            const key = `${step.id}:${requirement.connectionId}:${sourceScreenId}:${destinationScreenId}`;
            if (!navigationDiagnosticKeys.has(key)) {
              navigationDiagnosticKeys.add(key);
              const source = map.screens[sourceScreenId]?.title ?? sourceScreenId;
              const destination = map.screens[destinationScreenId]?.title ?? destinationScreenId;
              navigationDiagnostics.push({
                code: "unresolved-return",
                severity: "blocker",
                testId: test.id,
                testStepId: step.id,
                check: step.intent,
                recipeId: compiled.id,
                recipeStepId: recipeStep.id ?? `${compiled.id}:${stepIndex + 1}`,
                connectionId: requirement.connectionId,
                sourceScreenId,
                destinationScreenId,
                suggestion: `Teach or author a reviewed return from ${source} to ${destination}, then compile the Test again.`,
                suggestedAction: {
                  kind: "teach-return",
                  appMapId: map.id,
                  fromScreenId: sourceScreenId,
                  destinationScreenId,
                  blockedConnectionId: requirement.connectionId,
                },
              });
            }
          }
        }
        provenance.push({
          recipeId: compiled.id,
          stepIndex,
          recipeStepId: recipeStep.id ?? `${compiled.id}:${stepIndex + 1}`,
          testId: test.id,
          testStepId: step.id,
          bindingKind: step.binding.status === "resolved" ? step.binding.kind : "connections",
          referencedEntityIds: references,
        });
      }
      countSteps(compiled.steps.length, step);
    }
  };

  function recordSteps(
    id: string,
    recipeSteps: RecipeStep[],
    start: number,
    step: AppMapScenarioTestStep,
    referencedEntityIds: string[],
  ) {
    const fromText = step.binding.status === "unresolved";
    for (let index = start; index < recipeSteps.length; index += 1) {
      const recipeStep = recipeSteps[index]!;
      recipeStep.id =
        (!fromText && recipeStep.id?.trim()) || `relay-test-${step.id}-${index - start + 1}`;
      provenance.push({
        recipeId: id,
        stepIndex: index,
        recipeStepId: recipeStep.id,
        testId: test.id,
        testStepId: step.id,
        bindingKind: step.binding.status === "unresolved" ? "recipe-step" : step.binding.kind,
        referencedEntityIds,
      });
    }
    countSteps(recipeSteps.length - start, step);
  }

  return {
    compileMap,
    graph,
    provenance,
    destEndRecipeIds,
    omittedSteps,
    navigationDiagnostics,
    decorateRecipe,
    importRecipes,
    recordSteps,
    countSteps,
  };
}

function compileGraph(
  map: AppMap,
  test: AppMapScenarioTest,
  options: AppMapTestCompileOptions,
  selectedRouteTargetProfile: TargetProfile | undefined,
) {
  const {
    compileMap,
    graph,
    provenance,
    destEndRecipeIds,
    omittedSteps,
    navigationDiagnostics,
    decorateRecipe,
    importRecipes,
    recordSteps,
    countSteps,
  } = createTestGraph(map, test, options);
  const compileSequence = (steps: AppMapScenarioTestStep[], suffix: string): string => {
    const id = recipeId(map, test, suffix);
    const recipeSteps: RecipeStep[] = [];
    let previousInstructionPlan: AppMapCompiledFlow | undefined;
    let previousTerminalScreenId: string | undefined;
    let campaignSetupSteps: RecipeStep[] | undefined;
    let pendingEntryCheckpointScreenId =
      suffix === "root" ? options.entryCheckpointScreenId : undefined;
    for (const step of steps) {
      if (step.execution?.status === "disabled") {
        omittedSteps.push({
          stepId: step.id,
          intent: step.intent,
          reason: step.execution.reason,
          repairTargetId: step.execution.repairTargetId,
        });
        continue;
      }
      if (step.binding.status === "unresolved") {
        // Only explicit text bindings can execute without a recorded path.
        if (
          (step.kind !== "instruction" && step.kind !== "validation") ||
          !stepRunsFromText(step)
        ) {
          fail("unresolved-step", test, step, `${step.intent}: ${step.binding.reason}`);
        }
        if (pendingEntryCheckpointScreenId) continue;
        const start = recipeSteps.length;
        if (suffix === "root" && start === 0) {
          if (test.startUrl) {
            recipeSteps.push({ kind: "app", action: "open", url: test.startUrl });
          } else if (test.originApplication) {
            recipeSteps.push({ kind: "app", action: "open", app: test.originApplication });
          }
        }
        recipeSteps.push(
          compileTextStep(
            test,
            step,
            options.runtimeTargetProfile,
            selectedRouteTargetProfile?.platform,
          ),
        );
        if (step.capture || step.binding.localBrowser) {
          recipeSteps.push({
            kind: "screenshot",
            caption: `step:${step.id}:${step.intent}`,
            ...(step.capture ? { review: { mode: "later" as const, lookFor: step.intent } } : {}),
          });
        }
        recordSteps(id, recipeSteps, start, step, []);
        previousInstructionPlan = undefined;
        previousTerminalScreenId = undefined;
        continue;
      }
      if (pendingEntryCheckpointScreenId && step.kind !== "instruction") {
        continue;
      }
      const start = recipeSteps.length;
      const referencedEntityIds: string[] = [];
      switch (step.kind) {
        case "instruction": {
          if (pendingEntryCheckpointScreenId) campaignSetupSteps ??= [];
          else campaignSetupSteps ??= structuredClone(recipeSteps);
          const warmSourceScreenId = previousTerminalScreenId;
          const instruction = planInstruction({
            map,
            compileMap,
            test,
            step,
            connectionIds: step.binding.connectionIds,
            firstInRoot: suffix === "root" && start === 0,
            pendingEntryCheckpointScreenId,
            previousInstructionPlan,
            previousTerminalScreenId,
          });
          if (!instruction) continue;
          pendingEntryCheckpointScreenId = undefined;
          const {
            connections,
            plan,
            instructionGraph,
            transitionDependencies,
            terminalConnectionId,
          } = instruction;
          for (const [recipeKey, recipe] of Object.entries(instructionGraph)) {
            instructionGraph[recipeKey] = decorateRecipe(
              recipe,
              terminalConnectionId,
              step.capture === true,
            );
          }
          const recoveryTransition = transitionDependencies.at(-1);
          const { recoveryRecipeId, coldRecoveryRecipeId } = addInstructionRecovery({
            map,
            compileMap,
            instructionGraph,
            id,
            recoveryTransition,
            campaignSetupSteps,
          });
          if (connections.some((connection) => connection.destination.kind === "end")) {
            destEndRecipeIds.add(plan.rootRecipeId);
            for (const recipe of Object.values(instructionGraph)) {
              destEndRecipeIds.add(recipe.id);
            }
            if (step.capture) {
              stampDestEndCaptureReviewScreenshots(
                Object.values(instructionGraph),
                instructionGraph[plan.rootRecipeId],
                destEndRecipeIds,
                destEndCaptureScreenshot(step),
              );
            }
          }
          let cleanup: NonNullable<RecipeStep["check"]>["cleanup"];
          if (step.cleanup) {
            const compiledCleanup = compileAppMapRoutine(map, step.cleanup.routineId);
            importRecipes(step, compiledCleanup.recipes, [
              step.cleanup.routineId,
              step.cleanup.terminalScreenId,
            ]);
            cleanup = {
              recipeId: compiledCleanup.rootRecipeId,
              ...(step.cleanup.bindings
                ? { bindings: structuredClone(step.cleanup.bindings) }
                : {}),
              terminalScreenId: step.cleanup.terminalScreenId,
              onCancel: step.cleanup.onCancel,
            };
          }
          importRecipes(step, instructionGraph, step.binding.connectionIds);
          const coldCoverage = frozenColdCoverageEffects({
            graph,
            coverageRecipeId: plan.rootRecipeId,
            warmRecoveryRecipeId: recoveryRecipeId,
            cleanupRecipeId: cleanup?.recipeId,
            excludedRecipeIds: [coldRecoveryRecipeId],
            destEndRecipeIds,
          });
          if (coldCoverage[0]) {
            fail(
              "cold-coverage-effect",
              test,
              step,
              `Coverage recipe ${coldCoverage[0].recipeId} contains a state-destroying effect (${coldCoverage[0].reason})`,
            );
          }
          recipeSteps.push({
            kind: "module",
            recipeId: plan.rootRecipeId,
            check: {
              id: step.id,
              title: testInstructionDisplayTitle(map, step),
              ...(warmSourceScreenId ? { warmSourceScreenId } : {}),
              transitionDependencies,
              ...(recoveryRecipeId
                ? {
                    recovery: {
                      groupId: `transition:${recoveryTransition!.connectionId}`,
                      recipeId: recoveryRecipeId,
                      transitionId: recoveryTransition!.connectionId,
                      mode: "warm-transition",
                      ...(coldRecoveryRecipeId ? { coldRecipeId: coldRecoveryRecipeId } : {}),
                    },
                  }
                : {}),
              ...(cleanup ? { cleanup } : {}),
            },
          });
          referencedEntityIds.push(...step.binding.connectionIds);
          if (step.cleanup) {
            referencedEntityIds.push(step.cleanup.routineId, step.cleanup.terminalScreenId);
          }
          previousInstructionPlan = plan;
          const terminal = plan.connections.at(-1)?.destination;
          previousTerminalScreenId =
            cleanup?.terminalScreenId ??
            (terminal?.kind === "screen" ? terminal.screenId : plan.flow.startScreenId);
          break;
        }
        case "validation":
          recipeSteps.push(
            step.binding.kind === "assertion"
              ? assertionRecipeStep(map, test, step, step.binding.assertion)
              : structuredClone(step.binding.step),
          );
          if (step.binding.kind === "assertion" && step.binding.assertion.kind === "screen") {
            referencedEntityIds.push(step.binding.assertion.screenId);
          }
          break;
        case "extraction":
          recipeSteps.push({
            kind: "extract",
            as: step.binding.as,
            target: structuredClone(step.binding.target),
            ...(step.binding.role ? { role: step.binding.role } : {}),
          });
          break;
        case "manual":
          recipeSteps.push({
            kind: "pause",
            message: step.binding.message,
            ...(step.binding.reason ? { reason: step.binding.reason } : {}),
            ...(step.binding.verificationPhone
              ? { verificationPhone: step.binding.verificationPhone }
              : {}),
            ...(step.binding.labSms ? { labSms: structuredClone(step.binding.labSms) } : {}),
            ...(step.binding.resumeLabel ? { resumeLabel: step.binding.resumeLabel } : {}),
            ...(step.binding.timeoutMs === undefined ? {} : { timeoutMs: step.binding.timeoutMs }),
            ...(step.binding.verifyAfter
              ? { verifyAfter: structuredClone(step.binding.verifyAfter) }
              : {}),
          });
          break;
        case "module": {
          const compiled = compileAppMapRoutine(map, step.binding.routineId);
          importRecipes(step, compiled.recipes, step.binding.routineId);
          recipeSteps.push({
            kind: "module",
            recipeId: compiled.rootRecipeId,
            ...(step.binding.bindings ? { bindings: structuredClone(step.binding.bindings) } : {}),
          });
          referencedEntityIds.push(step.binding.routineId);
          break;
        }
        case "decision": {
          const thenRecipeId = compileSequence(step.thenSteps, `step:${step.id}:then`);
          const elseRecipeId = step.elseSteps?.length
            ? compileSequence(step.elseSteps, `step:${step.id}:else`)
            : undefined;
          recipeSteps.push({
            kind: "branch",
            input: step.binding.input,
            operator: step.binding.operator,
            ...(step.binding.expected === undefined ? {} : { expected: step.binding.expected }),
            thenRecipeId,
            ...(elseRecipeId ? { elseRecipeId } : {}),
          });
          break;
        }
        case "loop":
          recipeSteps.push({
            kind: "repeat",
            count: step.binding.count,
            recipeId: compileSequence(step.steps, `step:${step.id}:loop`),
          });
          break;
        case "script":
          recipeSteps.push({ kind: "script", source: step.binding.source });
          break;
      }
      if (step.capture && recipeSteps.at(-1)?.kind !== "screenshot") {
        const destEnd =
          step.kind === "instruction" &&
          step.binding.kind === "connections" &&
          step.binding.connectionIds.some(
            (connectionId) => map.connections[connectionId]?.destination.kind === "end",
          );
        if (destEnd) {
          const destModule = recipeSteps.at(-1);
          const destRecipe = destModule?.kind === "module" ? graph[destModule.recipeId] : undefined;
          stampDestEndCaptureReviewScreenshots(
            Object.values(graph),
            destRecipe,
            destEndRecipeIds,
            destEndCaptureScreenshot(step),
          );
        } else {
          recipeSteps.push({
            kind: "screenshot",
            caption: `step:${step.id}:${step.intent}`,
            // A step authored with capture:true is an expected evidence
            // checkpoint — reviewable by declaration, whether its binding was
            // proven by a reviewed recording commit or by a teach (both are
            // reviewed sources; teach commits only after destination proof).
            // Capture-completed still never means accepted; the human review
            // decision is recorded separately on the exact evidence.
            ...(step.binding.kind === "connections"
              ? { review: { mode: "later" as const, lookFor: step.intent } }
              : {}),
          });
        }
      }
      recordSteps(id, recipeSteps, start, step, referencedEntityIds);
    }
    if (suffix === "root" && test.capture?.mode === "final-screen" && recipeSteps.length) {
      recipeSteps.push({ kind: "screenshot", caption: `final:${test.name}` });
      // This implicit closing frame has no authored step.
      countSteps(1, steps[steps.length - 1]!);
    }
    graph[id] = {
      id,
      title: suffix === "root" ? test.name : `${test.name} · ${suffix}`,
      source: "custom",
      steps: recipeSteps,
      createdAt: map.createdAt,
      updatedAt: map.updatedAt,
    };
    return id;
  };

  const rootRecipeId = compileSequence(test.steps, "root");
  return { graph, rootRecipeId, provenance, omittedSteps, navigationDiagnostics, destEndRecipeIds };
}
