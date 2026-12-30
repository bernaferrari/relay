import {
  appMapTestExecutionSourceFromJob,
  captureHumanInterventionReproof,
  currentOperationContext,
  HumanInterventionReproofUnavailableError,
  humanInterventionNeedsReproof,
} from "@relay/core";
import { assertJobAccess } from "./access-control.js";
import {
  appMapTestExecutionReviewHttpError,
  requireScopedAppMapTestExecution,
} from "./app-map/app-map-test-execution-guard.js";
import {
  browserJobTargetId,
  httpErrorFromAccountNeedsRelogin,
  rejectBlockedClaimedBrowserJob,
} from "./claimed-browser-job-admission.js";
import { HttpError, json, matchPath } from "./http.js";
import { assertCurrentBrowserExecutionProfile } from "./browser/browser-execution-profile-admission.js";
import type { JobRouteContext, JobRouteRuntime } from "./job-routes.js";

export async function handleJobResume(
  context: JobRouteContext,
  runtime: JobRouteRuntime,
): Promise<boolean> {
  const { method, pathname, response: res, scope } = context;
  const resumeMatch = matchPath(pathname, "/jobs/:id/resume");
  if (method === "POST" && resumeMatch) {
    const paused = runtime.getJob(resumeMatch.id!);
    assertJobAccess(scope, paused);
    await requireScopedAppMapTestExecution(appMapTestExecutionSourceFromJob(paused));
    await assertCurrentBrowserExecutionProfile({ execution: paused, runtime });
    await rejectBlockedClaimedBrowserJob({
      projectId: paused.projectId ?? scope.projectId,
      targetId: browserJobTargetId(paused),
      browserCaseProfile: paused.browserCaseProfile,
      targetProfile: paused.targetProfile,
      parentAuthenticationHealth: paused.authenticationHealth,
    });
    if (humanInterventionNeedsReproof(paused)) {
      const operation = currentOperationContext();
      if (!operation) throw new HttpError(400, "Actor-aware operation context is required");
      if (paused.targetContext.kind !== "device") {
        throw new HttpError(409, "The intervened target cannot be re-proven");
      }
      const targetId = paused.targetContext.serial;
      try {
        await captureHumanInterventionReproof({
          job: paused,
          operation,
          targetId,
          capture: {
            captureSnapshot: () =>
              runtime.captureSnapshot({ serial: targetId, includeVisual: true }),
            ...(paused.targetContext.platform === "ios"
              ? {
                  captureScreenshot: () =>
                    runtime.captureScreenshot({
                      serial: targetId,
                      caption: "human intervention reproof",
                      ephemeral: true,
                      includeScreenMatch: false,
                    }),
                  cleanupScreenshot: runtime.cleanupScreenshot,
                }
              : {}),
          },
        });
      } catch (error) {
        if (error instanceof HumanInterventionReproofUnavailableError) {
          throw new HttpError(409, error.message, {
            code: error.code,
            jobId: paused.id,
            targetId,
            recovery:
              paused.targetContext.platform === "ios"
                ? "Keep the run paused. Capture coherent screenshots around a fresh current accessibility snapshot after the human repair, then resume."
                : "Keep the run paused. Capture a fresh current accessibility snapshot with named controls after the human repair, then resume.",
          });
        }
        throw new HttpError(
          409,
          error instanceof Error ? error.message : "The intervened target could not be re-proven",
          {
            code: "TARGET_INTERVENTION_REPROOF_FAILED",
            jobId: paused.id,
            targetId,
            recovery: "Observe the repaired target successfully before resuming this run.",
          },
        );
      }
    }
    try {
      const job = await runtime.resumeJob(resumeMatch.id!);
      json(res, 200, { job });
    } catch (error) {
      const reviewError = appMapTestExecutionReviewHttpError(error);
      if (reviewError) throw reviewError;
      const relogin = httpErrorFromAccountNeedsRelogin(error);
      if (relogin) throw relogin;
      throw error;
    }
    return true;
  }

  return false;
}
