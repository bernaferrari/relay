import {
  appMapTestExecutionSourceFromRun,
  readPersistedRun,
  readBuild,
  prepareSameConfigurationReplay,
} from "@relay/core";

import { requireScopedAppMapTestExecution } from "./app-map/app-map-test-execution-guard.js";
import {
  browserJobTargetId,
  rejectBlockedClaimedBrowserJob,
} from "./claimed-browser-job-admission.js";
import { assertPersistedRunExecutionTargetRouteControl } from "./execution-target-route-control.js";
import { HttpError, json, matchPath, parseJsonOperationInput } from "./http.js";
import { assertCurrentBrowserExecutionProfile } from "./browser/browser-execution-profile-admission.js";
import type { JobRouteContext, JobRouteRuntime } from "./job-routes.js";

export async function handleJobReplay(
  context: JobRouteContext,
  runtime: JobRouteRuntime,
): Promise<boolean> {
  const { method, pathname, url, request: req, response: res, scope } = context;
  const replayMatch = matchPath(pathname, "/runs/:id/replay");
  if (method === "POST" && replayMatch) {
    const run = await readPersistedRun(replayMatch.id!);
    if (!run) throw new HttpError(404, "Recorded run not found");
    if (
      !scope.localTrusted &&
      (run.projectId !== scope.projectId || run.ownerId !== scope.subject)
    ) {
      throw new HttpError(404, "Recorded run not found");
    }
    if (
      Array.isArray(run.artifacts) &&
      run.artifacts.some((artifact) => artifact?.kind === "e2e-execution")
    )
      throw new HttpError(
        409,
        "Open the e2e project to run its original source; this Run cannot use native replay",
      );
    await requireScopedAppMapTestExecution(appMapTestExecutionSourceFromRun(run));
    await assertCurrentBrowserExecutionProfile({ execution: run, runtime });
    await assertPersistedRunExecutionTargetRouteControl({
      scope,
      run,
      assertLocalTargetControl: runtime.assertTargetControl,
    });
    const { mode = "saved-steps" } = await parseJsonOperationInput(req, "run.replay", url, {
      runId: run.id,
    });
    const authenticationHealth = await rejectBlockedClaimedBrowserJob({
      projectId: run.projectId ?? scope.projectId,
      targetId: browserJobTargetId(run),
      browserCaseProfile: run.browserCaseProfile,
      targetProfile: run.targetProfile,
      parentAuthenticationHealth: run.authenticationHealth,
    });
    try {
      if (mode === "same-configuration") {
        const buildId = run.sourceRevision?.buildId;
        if (!buildId) {
          throw new HttpError(
            409,
            "Same-configuration replay requires a persisted immutable build identity",
          );
        }
        const build = await readBuild(scope.projectId, buildId);
        if (!build) throw new HttpError(409, `Recorded build ${buildId} is unavailable`);
        const target = run.executionTarget;
        if (target?.kind !== "local-device") {
          throw new HttpError(
            409,
            "Same-configuration replay requires a locally controllable device target",
          );
        }
        const device = (await runtime.listDevices()).find(
          (candidate) => candidate.serial === target.identity.value,
        );
        if (!device)
          throw new HttpError(409, `Recorded target ${target.identity.value} is unavailable`);
        const targetContext = {
          kind: "device" as const,
          platform: target.platform,
          serial: target.identity.value,
        };
        await prepareSameConfigurationReplay({
          run,
          build,
          target: targetContext,
          targetKind: device.kind,
        });
      }
      const job = runtime.replayPersistedRun(
        run,
        "saved-steps",
        authenticationHealth ? { authenticationHealth } : {},
      );
      json(res, 202, { job });
    } catch (error) {
      throw new HttpError(409, error instanceof Error ? error.message : String(error));
    }
    return true;
  }

  return false;
}
