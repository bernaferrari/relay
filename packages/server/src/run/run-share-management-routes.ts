import {
  createRunShare,
  listPersistedRuns,
  listRunShares,
  runsRoot,
  revokeRunShare,
} from "@relay/core";
import { recordAudit } from "../security.js";
import { HttpError, json, matchPath, parseJsonOperationInput } from "../http.js";
import type { RunRouteContext } from "./run-routes.js";
import { loadScopedRun, reviewActor } from "./run-access.js";

export async function handleRunShareManagementRoute(context: RunRouteContext): Promise<boolean> {
  const { method, pathname, url, request, response, scope } = context;
  const shareRevokeMatch = matchPath(pathname, "/runs/:id/shares/:shareId/revoke");
  if (method === "POST" && shareRevokeMatch) {
    const run = await loadScopedRun(shareRevokeMatch.id!, scope);
    const actor = reviewActor(context);
    const share = await revokeRunShare({
      root: runsRoot(),
      id: shareRevokeMatch.shareId!,
      scope: {
        projectId: run.projectId ?? "local",
        ...(run.ownerId ? { ownerId: run.ownerId } : {}),
        localTrusted: scope.localTrusted,
      },
      actorId: actor.id,
    });
    if (!share) throw new HttpError(404, "Run share not found");
    recordAudit(scope, {
      action: "run.share.revoke",
      resource: `${run.id}:${share.id}`,
      result: "allow",
    });
    json(response, 200, { share });
    return true;
  }

  const sharesMatch = matchPath(pathname, "/runs/:id/shares");
  if (sharesMatch) {
    const run = await loadScopedRun(sharesMatch.id!, scope);
    const shareScope = {
      projectId: run.projectId ?? "local",
      ...(run.ownerId ? { ownerId: run.ownerId } : {}),
      localTrusted: scope.localTrusted,
    };
    if (method === "GET") {
      json(response, 200, {
        shares: await listRunShares(runsRoot(), { ...shareScope, runId: run.id }),
      });
      return true;
    }
    if (method === "POST") {
      const { expiresInHours, includeBatch = false } = await parseJsonOperationInput(
        request,
        "run.share.create",
        url,
        { runId: run.id },
      );
      let created;
      try {
        created = await createRunShare({
          root: runsRoot(),
          run,
          relatedRuns:
            includeBatch && run.batchId
              ? await listPersistedRuns(Number.MAX_SAFE_INTEGER, undefined, run.batchId)
              : [],
          actorId: reviewActor(context).id,
          expiresAt: Date.now() + expiresInHours * 60 * 60 * 1_000,
          includeBatch,
        });
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : String(error));
      }
      recordAudit(scope, {
        action: "run.share.create",
        resource: `${run.id}:${created.share.id}`,
        result: "allow",
      });
      json(response, 201, created);
      return true;
    }
  }

  return false;
}
