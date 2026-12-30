import { readPersistedRun, type PersistedRun } from "@relay/core";
import { recordAudit, resolveCommandActor, type RequestContext } from "../security.js";
import { HttpError } from "../http.js";
import type { RunRouteContext } from "./run-routes.js";

function assertRunAccess(
  scope: RequestContext,
  run: Awaited<ReturnType<typeof readPersistedRun>>,
): asserts run is NonNullable<Awaited<ReturnType<typeof readPersistedRun>>> {
  if (!run) throw new HttpError(404, "Run not found");
  if (scope.localTrusted) return;
  if (run.projectId !== scope.projectId || run.ownerId !== scope.subject) {
    recordAudit(scope, { action: "run.access", resource: run.id, result: "deny" });
    throw new HttpError(404, "Run not found");
  }
}

export function runVisibleToScope(
  scope: RequestContext,
  run: { projectId?: string; ownerId?: string },
): boolean {
  return scope.localTrusted || (run.projectId === scope.projectId && run.ownerId === scope.subject);
}

export async function loadScopedRun(id: string, scope: RequestContext): Promise<PersistedRun> {
  const run = await readPersistedRun(id);
  assertRunAccess(scope, run);
  return run;
}

export function reviewActor(context: RunRouteContext): {
  id: string;
  kind: "human" | "agent" | "system";
} {
  const actor = resolveCommandActor(context.request.headers, context.scope);
  return { id: actor.actorId, kind: actor.actorKind };
}
