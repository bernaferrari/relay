import {
  appMapTestExecutionSourceFromJob,
  currentOperationContext,
  freezeRecipeExecution,
  readProjectVariables,
  referencedRuntimeInputs,
  resolveJobDevicePlatform,
  sensitiveInputNames,
} from "@relay/core";
import { assertJobAccess } from "./access-control.js";
import { requireScopedAppMapTestExecution } from "./app-map/app-map-test-execution-guard.js";
import {
  browserCaseProfileForAdmission,
  browserJobTargetId,
  httpErrorFromAccountNeedsRelogin,
  rejectBlockedClaimedBrowserJob,
} from "./claimed-browser-job-admission.js";
import {
  assertExecutionTargetRouteControl,
  assertJobExecutionTargetRouteControl,
} from "./execution-target-route-control.js";
import { HttpError, json, matchPath, parseJsonBody } from "./http.js";
import { type RequestContext } from "./security.js";
import { assertCurrentBrowserExecutionProfile } from "./browser/browser-execution-profile-admission.js";
import { assertExecutionTargetRef, type ExecutionTargetRef } from "@relay/protocol";
import type { JobRouteContext, JobRouteRuntime } from "./job-routes.js";

async function retryScopedJob(scope: RequestContext, runtime: JobRouteRuntime, id: string) {
  const previous = runtime.getJob(id);
  assertJobAccess(scope, previous);
  await requireScopedAppMapTestExecution(appMapTestExecutionSourceFromJob(previous));
  await assertCurrentBrowserExecutionProfile({ execution: previous, runtime });
  await assertJobExecutionTargetRouteControl({
    scope,
    job: previous,
    assertLocalTargetControl: runtime.assertTargetControl,
  });
  const authenticationHealth = await rejectBlockedClaimedBrowserJob({
    projectId: previous.projectId ?? scope.projectId,
    targetId: browserJobTargetId(previous),
    browserCaseProfile: previous.browserCaseProfile,
    targetProfile: previous.targetProfile,
    parentAuthenticationHealth: previous.authenticationHealth,
  });
  try {
    return runtime.retryJob(id, authenticationHealth ? { authenticationHealth } : {});
  } catch (error) {
    throw (
      httpErrorFromAccountNeedsRelogin(error) ??
      new HttpError(400, error instanceof Error ? error.message : String(error))
    );
  }
}

export async function handleJobStart(
  context: JobRouteContext,
  runtime: JobRouteRuntime,
): Promise<boolean> {
  const { method, pathname, request: req, response: res, scope } = context;
  const retryMatch = matchPath(pathname, "/jobs/:id/retry");
  if (method === "POST" && retryMatch) {
    const job = await retryScopedJob(scope, runtime, retryMatch.id!);
    json(res, 202, { job });
    return true;
  }

  if (method === "POST" && pathname === "/jobs") {
    const body = (await parseJsonBody(req)) as {
      recipe?: string;
      serial?: string;
      platform?: "android" | "ios";
      targetKind?: "device" | "browser";
      browserTargetId?: string;
      prodAccountMatch?: string;
      retryOf?: string;
      variables?: Record<string, string>;
      executionTarget?: unknown;
    };
    if (!body.recipe && !body.retryOf) {
      throw new HttpError(400, "recipe is required");
    }
    if (body.recipe && !scope.localTrusted) {
      throw new HttpError(403, "Recipe jobs require a project-owned recipe store");
    }
    if (body.retryOf) {
      const job = await retryScopedJob(scope, runtime, body.retryOf);
      json(res, 202, { job });
      return true;
    }
    let executionTarget: ExecutionTargetRef | undefined;
    if (body.executionTarget !== undefined) {
      try {
        assertExecutionTargetRef(body.executionTarget);
        // Do not let a request object be mutated after admission but before
        // the core factory freezes its own canonical copy.
        executionTarget = structuredClone(body.executionTarget);
      } catch {
        throw new HttpError(400, "executionTarget must be a valid execution target reference");
      }
      await assertExecutionTargetRouteControl({
        scope,
        target: executionTarget,
        assertLocalTargetControl: runtime.assertTargetControl,
        source: "enqueue",
      });
    } else {
      await runtime.assertTargetControl(scope, body.browserTargetId ?? body.serial);
    }
    const platform =
      (executionTarget?.platform === "browser" ? undefined : executionTarget?.platform) ??
      body.platform ??
      (body.browserTargetId ? undefined : await resolveJobDevicePlatform(body.serial));
    const admittedBrowserTargetId =
      executionTarget?.kind === "local-browser"
        ? executionTarget.identity.value
        : (body.browserTargetId ?? (body.targetKind === "browser" ? body.serial : undefined));
    const browserCaseProfile = await browserCaseProfileForAdmission(admittedBrowserTargetId);
    const authenticationHealth = await rejectBlockedClaimedBrowserJob({
      projectId: scope.projectId,
      targetId: admittedBrowserTargetId,
      browserCaseProfile,
    });
    let job;
    try {
      const frozenRecipe = body.recipe ? await freezeRecipeExecution(body.recipe) : undefined;
      const definitions = body.variables ? await readProjectVariables(scope.projectId) : undefined;
      const variables = frozenRecipe
        ? referencedRuntimeInputs(
            frozenRecipe.recipeGraph,
            definitions?.value ?? [],
            body.variables,
          )
        : body.variables;
      job = runtime.enqueueJob({
        recipe: body.recipe!,
        ...frozenRecipe,
        executionTarget,
        serial: body.serial,
        platform,
        targetKind: body.targetKind,
        browserTargetId: body.browserTargetId,
        browserCaseProfile,
        ...(authenticationHealth ? { authenticationHealth } : {}),
        prodAccountMatch: body.prodAccountMatch,
        variables,
        sensitiveInputNames: definitions
          ? sensitiveInputNames(definitions.value, variables ?? {})
          : [],
        projectId: scope.projectId,
        ownerId: currentOperationContext()!.actorId,
      });
    } catch (err) {
      const relogin = httpErrorFromAccountNeedsRelogin(err);
      if (relogin) throw relogin;
      // Invalid or missing compiled execution plans are client errors, not server faults.
      const message = err instanceof Error ? err.message : String(err);
      throw new HttpError(400, message);
    }
    json(res, 202, { job });
    return true;
  }

  return false;
}
