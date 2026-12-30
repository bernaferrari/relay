import {
  currentOperationContext,
  freezeRecipeExecution,
  prepareCasePlan,
  readProjectVariables,
  referencedVariableIds,
  redactCasePlan,
  resolveJobDevicePlatform,
  sensitiveInputNames,
} from "@relay/core";
import { assertTargetControl } from "./access-control.js";
import {
  browserCaseProfileForAdmission,
  rejectBlockedClaimedBrowserJob,
} from "./claimed-browser-job-admission.js";
import { enqueueCompatibilityBatch } from "./compatibility-jobs.js";
import { HttpError, json, parseJsonBody } from "./http.js";
import { recordAudit } from "./security.js";
import type { JobRouteContext, JobRouteRuntime } from "./job-routes.js";

export async function handleJobBatch(
  context: JobRouteContext,
  runtime: JobRouteRuntime,
): Promise<boolean> {
  const { method, pathname, request: req, response: res, scope } = context;
  if (method === "POST" && pathname === "/jobs/matrix") {
    const body = (await parseJsonBody(req)) as {
      recipe?: string;
      serial?: string;
      platform?: "android" | "ios";
      targetKind?: "device" | "browser";
      browserTargetId?: string;
      prodAccountMatch?: string;
      repetitions?: number;
      seed?: number;
      projectId?: string;
    };
    if (!body.recipe) throw new HttpError(400, "recipe is required");
    if (!scope.localTrusted) {
      throw new HttpError(403, "Recipe jobs require a project-owned recipe store");
    }
    await assertTargetControl(scope, body.browserTargetId ?? body.serial);
    const platform =
      body.platform ??
      (body.browserTargetId ? undefined : await resolveJobDevicePlatform(body.serial));
    const browserCaseProfile = await browserCaseProfileForAdmission(
      body.browserTargetId ?? (body.targetKind === "browser" ? body.serial : undefined),
    );
    const authenticationHealth = await rejectBlockedClaimedBrowserJob({
      projectId: scope.projectId,
      targetId: body.browserTargetId ?? (body.targetKind === "browser" ? body.serial : undefined),
      browserCaseProfile,
    });
    if (body.projectId?.trim() && body.projectId.trim() !== scope.projectId) {
      recordAudit(scope, { action: "run.matrix", resource: "project", result: "deny" });
      throw new HttpError(403, "Project is outside the authenticated scope");
    }
    const definitions = await readProjectVariables(scope.projectId);
    const frozenRecipe = await freezeRecipeExecution(body.recipe);
    const matrix = await prepareCasePlan({
      variables: definitions.value,
      dataIds: referencedVariableIds(frozenRecipe.recipeGraph, definitions.value),
      repetitions: body.repetitions,
      seed: body.seed,
    });
    const safeMatrix = redactCasePlan(matrix, definitions.value);
    const jobs = matrix.cases.map((item) =>
      runtime.enqueueJob({
        recipe: frozenRecipe.recipeSnapshot.id,
        ...frozenRecipe,
        serial: body.serial,
        platform,
        targetKind: body.targetKind,
        browserTargetId: body.browserTargetId,
        browserCaseProfile,
        ...(authenticationHealth ? { authenticationHealth } : {}),
        prodAccountMatch: body.prodAccountMatch,
        variables: item.values,
        sensitiveInputNames: sensitiveInputNames(definitions.value, item.values),
        batchId: matrix.id,
        caseIndex: item.index,
        caseCount: matrix.cases.length,
        artifacts: [
          {
            kind: "frozen-inputs",
            capturedAt: matrix.createdAt,
            data: {
              matrixId: matrix.id,
              seed: matrix.seed,
              caseIndex: item.index,
              caseCount: matrix.cases.length,
              values: safeMatrix.cases[item.index]!.values,
              provenance: safeMatrix.cases[item.index]!.provenance,
            },
          },
        ],
        projectId: scope.projectId,
        ownerId: currentOperationContext()!.actorId,
      }),
    );
    json(res, 202, { matrix: safeMatrix, jobs });
    return true;
  }

  if (
    method === "POST" &&
    (pathname === "/jobs/compatibility-matrix" || pathname === "/jobs/soak")
  ) {
    const policy =
      pathname === "/jobs/soak"
        ? { kind: "soak" as const, maxRepetitions: 100, maxJobs: 500 }
        : { kind: "compatibility" as const, maxRepetitions: 20, maxJobs: 200 };
    json(
      res,
      202,
      await enqueueCompatibilityBatch(scope, await parseJsonBody(req), policy, runtime),
    );
    return true;
  }
  return false;
}
