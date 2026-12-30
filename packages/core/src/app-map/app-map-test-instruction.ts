import type {
  AppMap,
  AppMapCompiledFlow,
  AppMapScenarioTest,
  AppMapScenarioTestStep,
  RecipeStep,
} from "@relay/protocol";
import { compileAppMapConnection, compileAppMapFlow } from "./app-map-compiler.js";
import {
  compiledFlowGraphFromLiveCheckpoint,
  warmCompiledFlowGraphFromSharedPrefix,
} from "./app-map-itinerary.js";
import { leftoverWarmConfirmationSteps } from "../app-map/leftover-origin-recovery.js";
import type { Recipe } from "../recipe/recipes.js";
import { asRecipe, fail } from "./app-map-test-compile-support.js";

type Instruction = Extract<AppMapScenarioTestStep, { kind: "instruction" }>;

/** Build the path from the live checkpoint or the preceding instruction.
 * A missing checkpoint on this path skips the instruction as cold setup. */
export function planInstruction({
  map,
  compileMap,
  test,
  step,
  connectionIds,
  firstInRoot,
  pendingEntryCheckpointScreenId,
  previousInstructionPlan,
  previousTerminalScreenId,
}: {
  map: AppMap;
  compileMap: AppMap;
  test: AppMapScenarioTest;
  step: Instruction;
  connectionIds: readonly string[];
  firstInRoot: boolean;
  pendingEntryCheckpointScreenId?: string;
  previousInstructionPlan?: AppMapCompiledFlow;
  previousTerminalScreenId?: string;
}) {
  const connections = connectionIds.map((connectionId) => {
    const connection = map.connections[connectionId];
    if (!connection)
      fail("missing-reference", test, step, `Connection ${connectionId} does not exist`);
    if (connection.state !== "ready")
      fail("draft-connection", test, step, `Connection ${connectionId} is not ready`);
    return connection;
  });
  const firstConnection = connections[0]!;
  const flowId = `relay-test-${test.id}-${step.id}`;
  const plan = compileAppMapFlow(
    {
      ...compileMap,
      flows: {
        ...compileMap.flows,
        [flowId]: {
          organizationId: map.organizationId,
          projectId: map.projectId,
          appMapId: map.id,
          id: flowId,
          name: step.intent,
          startScreenId: firstConnection.fromScreenId,
          connectionIds: [...connectionIds],
          createdAt: test.createdAt,
          updatedAt: test.updatedAt,
        },
      },
    },
    flowId,
  );
  let instructionGraph = Object.fromEntries(
    Object.values(plan.recipes).map((compiled) => [compiled.id, asRecipe(map, compiled)]),
  );
  if (pendingEntryCheckpointScreenId) {
    const live = compiledFlowGraphFromLiveCheckpoint(
      map,
      instructionGraph,
      plan,
      pendingEntryCheckpointScreenId,
    );
    if (!live) {
      // This instruction does not cross the requested checkpoint, so
      // it belongs to cold setup and is omitted from this explicit
      // warm execution plan.
      return undefined;
    }
    instructionGraph = live;
  } else if (previousInstructionPlan) {
    instructionGraph = warmCompiledFlowGraphFromSharedPrefix(
      map,
      instructionGraph,
      plan,
      previousInstructionPlan,
      previousTerminalScreenId,
    );
  }
  const transitionDependencies = connections.map((connection) => {
    const destination = structuredClone(connection.destination);
    const destinationScreen =
      destination.kind === "screen" ? map.screens[destination.screenId] : undefined;
    return {
      connectionId: connection.id,
      originScreenId: connection.fromScreenId,
      destination,
      ...(destinationScreen?.handoff?.ownerApp
        ? { expectedApp: destinationScreen.handoff.ownerApp }
        : {}),
    };
  });
  const terminalConnectionId = plan.connections.at(-1)?.connectionId;
  // The initial saved-origin check already proves the screen before a
  // passive self-loop. Retain its destination check and capture, while
  // preserving source proofs for every mutating or later transition.
  if (firstInRoot && plan.connections.length === 1) {
    const connection = map.connections[plan.connections[0]!.connectionId];
    const selfLoop =
      connection?.destination.kind === "screen" &&
      connection.fromScreenId === connection.destination.screenId &&
      connection.actions.every((action) => action.kind === "passive");
    const rootRecipe = instructionGraph[plan.rootRecipeId];
    if (
      selfLoop &&
      rootRecipe?.steps[0]?.kind === "expect-screen" &&
      rootRecipe.steps[0].id?.startsWith("relay-source-")
    ) {
      rootRecipe.steps = rootRecipe.steps.slice(1);
    }
  }

  return { connections, plan, instructionGraph, transitionDependencies, terminalConnectionId };
}

/** Warm confirmation replays one transition. A cold proposal also includes setup. */
export function addInstructionRecovery({
  map,
  compileMap,
  instructionGraph,
  id,
  recoveryTransition,
  campaignSetupSteps,
}: {
  map: AppMap;
  compileMap: AppMap;
  instructionGraph: Record<string, Recipe>;
  id: string;
  recoveryTransition?: { connectionId: string; originScreenId: string };
  campaignSetupSteps: RecipeStep[];
}) {
  let recoveryRecipeId: string | undefined;
  let coldRecoveryRecipeId: string | undefined;

  if (recoveryTransition) {
    const connectionPlan = compileAppMapConnection(compileMap, recoveryTransition.connectionId);
    for (const compiled of Object.values(connectionPlan.recipes)) {
      instructionGraph[compiled.id] = asRecipe(map, compiled);
    }
    const connectionRoot = instructionGraph[connectionPlan.rootRecipeId]!;
    recoveryRecipeId = `${id}:confirm:${recoveryTransition.connectionId}`;
    const leftoverWarmSteps = leftoverWarmConfirmationSteps(map, recoveryTransition.originScreenId);
    instructionGraph[recoveryRecipeId] = {
      id: recoveryRecipeId,
      title: `${connectionRoot.title} · warm transition confirmation`,
      source: "custom",
      steps: [...leftoverWarmSteps, ...structuredClone(connectionRoot.steps)],
      createdAt: map.createdAt,
      updatedAt: map.updatedAt,
    };
    if (campaignSetupSteps.length > 0) {
      coldRecoveryRecipeId = `${id}:proposed-cold-recovery:${recoveryTransition.connectionId}`;
      instructionGraph[coldRecoveryRecipeId] = {
        id: coldRecoveryRecipeId,
        title: `${connectionRoot.title} · proposed cold recovery`,
        source: "custom",
        steps: [...structuredClone(campaignSetupSteps), ...structuredClone(connectionRoot.steps)],
        createdAt: map.createdAt,
        updatedAt: map.updatedAt,
      };
    }
  }

  return { recoveryRecipeId, coldRecoveryRecipeId };
}
