import http from "node:http";
import {
  captureScreenshot,
  captureSnapshot,
  cancelJob,
  currentOperationContext,
  cleanupScreenshot,
  enqueueJob,
  getActiveJobs,
  getJob,
  listJobs,
  pauseJob,
  prepareJobBatch,
  readTarget,
  resumeJob,
  retryJob,
  replayPersistedRun,
  listDeviceLeases,
  listDevices,
  listTargetWorkers,
  releaseDeviceLease,
  summarizeJob,
  type TestJob,
} from "@relay/core";
import { admitTargetControl, assertJobAccess, assertTargetControl } from "./access-control.js";
import { preflightLocalCampaignAdmission } from "./local-combine-campaign-admission.js";
import { HttpError, json, matchPath, parseJsonBody, parseLimit } from "./http.js";
import { recordAudit, type RequestContext } from "./security.js";
import { sendHumanInterventionReproofEvidence } from "./human-intervention-reproof-evidence.js";
import type { verifyCampaignDurationCohortEvidence } from "./campaign/campaign-duration-cohort-evidence.js";
import { type LocalCampaignAdmissionPreflightRequest } from "@relay/protocol";
import { handleJobBatch } from "./job-batch-routes.js";
import { handleJobCombine } from "./job-combine-routes.js";
import { handleJobStart } from "./job-start-routes.js";
import { handleJobReplay } from "./job-replay-routes.js";
import { handleJobResume } from "./job-resume-routes.js";

export type JobRouteRuntime = {
  getJob: typeof getJob;
  readTarget: typeof readTarget;
  assertTargetControl: typeof assertTargetControl;
  admitTargetControl: typeof admitTargetControl;
  listDevices: typeof listDevices;
  listDeviceLeases: typeof listDeviceLeases;
  listTargetWorkers: typeof listTargetWorkers;
  releaseDeviceLease: typeof releaseDeviceLease;
  /** Optional test seam. Normal local admission re-derives cohort evidence
   * from persisted project runs when this is not supplied. */
  verifyCampaignDurationCohortEvidence?: typeof verifyCampaignDurationCohortEvidence;
  enqueueJob: typeof enqueueJob;
  captureScreenshot: typeof captureScreenshot;
  captureSnapshot: typeof captureSnapshot;
  cleanupScreenshot: typeof cleanupScreenshot;
  retryJob: typeof retryJob;
  replayPersistedRun: typeof replayPersistedRun;
  resumeJob: (id: string) => TestJob | Promise<TestJob>;
  prepareJobBatch: typeof prepareJobBatch;
};

export const defaultJobRouteRuntime: JobRouteRuntime = {
  getJob,
  readTarget,
  assertTargetControl,
  admitTargetControl,
  listDevices,
  listDeviceLeases,
  listTargetWorkers,
  releaseDeviceLease,
  enqueueJob,
  captureScreenshot,
  captureSnapshot,
  cleanupScreenshot,
  retryJob,
  replayPersistedRun,
  resumeJob,
  prepareJobBatch,
};

export type JobRouteContext = {
  method: string;
  pathname: string;
  url: URL;
  request: http.IncomingMessage;
  response: http.ServerResponse;
  scope: RequestContext;
  runtime?: Partial<JobRouteRuntime>;
};

/** The job this caller may cancel. Another project's earlier job is not active here. */
export function scopedActiveJob(
  jobs: readonly TestJob[],
  scope: Pick<RequestContext, "localTrusted" | "projectId" | "subject">,
  targetId?: string,
): TestJob | undefined {
  const visible = jobs.filter(
    (job) =>
      scope.localTrusted || (job.projectId === scope.projectId && job.ownerId === scope.subject),
  );
  if (targetId) {
    return visible.find((job) => (job.browserTargetId ?? job.serial) === targetId);
  }
  return visible.find((job) => job.status === "running") ?? visible.at(-1);
}

export async function handleJobRoute(context: JobRouteContext): Promise<boolean> {
  const { method, pathname, url, request: req, response: res, scope } = context;
  const runtime = { ...defaultJobRouteRuntime, ...context.runtime };
  if (method === "POST" && pathname === "/jobs/local-admission/preflight") {
    const body = (await parseJsonBody(req)) as LocalCampaignAdmissionPreflightRequest;
    const preflight = await preflightLocalCampaignAdmission({
      scope,
      workItems: body.workItems,
      request: body.request,
      runtime: {
        listDevices: runtime.listDevices,
        listDeviceLeases: runtime.listDeviceLeases,
        listTargetWorkers: runtime.listTargetWorkers,
        assertTargetControl: runtime.assertTargetControl,
        admitTargetControl: runtime.admitTargetControl,
        releaseDeviceLease: runtime.releaseDeviceLease,
        ...(runtime.verifyCampaignDurationCohortEvidence
          ? {
              verifyCampaignDurationCohortEvidence: runtime.verifyCampaignDurationCohortEvidence,
            }
          : {}),
      },
      actorId: currentOperationContext()?.actorId ?? scope.subject,
    });
    json(res, 200, preflight);
    return true;
  }
  if (method === "GET" && pathname === "/jobs") {
    const limit = parseLimit(url.searchParams.get("limit"), 50);
    const activeJobs = getActiveJobs().filter(
      (job) =>
        scope.localTrusted || (job.projectId === scope.projectId && job.ownerId === scope.subject),
    );
    const active = scopedActiveJob(activeJobs, scope);
    json(res, 200, {
      jobs: (scope.localTrusted
        ? listJobs(limit)
        : listJobs(limit).filter(
            (job) => job.projectId === scope.projectId && job.ownerId === scope.subject,
          )
      ).map(summarizeJob),
      // `active` is the job POST /jobs/active/cancel will stop.
      active: active ? summarizeJob(active) : null,
      activeJobs: activeJobs.map(summarizeJob),
    });
    return true;
  }

  const humanReproofEvidenceMatch = matchPath(
    pathname,
    "/jobs/:id/human-intervention-reproof/evidence/:sha256",
  );
  if (method === "GET" && humanReproofEvidenceMatch) {
    const job = runtime.getJob(humanReproofEvidenceMatch.id!);
    assertJobAccess(scope, job);
    await sendHumanInterventionReproofEvidence({
      response: res,
      artifacts: job.artifacts,
      sha256: humanReproofEvidenceMatch.sha256!,
    });
    recordAudit(scope, {
      action: "job.human-intervention-reproof.evidence.read",
      resource: `${job.id}:${humanReproofEvidenceMatch.sha256}`,
      result: "allow",
    });
    return true;
  }

  const jobMatch = matchPath(pathname, "/jobs/:id");
  if (method === "GET" && jobMatch) {
    const job = getJob(jobMatch.id!);
    assertJobAccess(scope, job);
    json(res, 200, { job });
    return true;
  }

  if (await handleJobStart(context, runtime)) return true;
  if (await handleJobReplay(context, runtime)) return true;
  if (method === "POST" && pathname === "/jobs/active/cancel") {
    const body = (await parseJsonBody(req)) as { targetId?: unknown };
    const targetId = typeof body.targetId === "string" ? body.targetId.trim() : undefined;
    const active = scopedActiveJob(getActiveJobs(), scope, targetId);
    if (!active) throw new HttpError(404, "No active job");
    assertJobAccess(scope, active);
    const job = cancelJob(active.id);
    json(res, 200, { job });
    return true;
  }

  const cancelMatch = matchPath(pathname, "/jobs/:id/cancel");
  if (method === "POST" && cancelMatch) {
    assertJobAccess(scope, getJob(cancelMatch.id!));
    const job = cancelJob(cancelMatch.id!);
    json(res, 200, { job });
    return true;
  }

  const pauseMatch = matchPath(pathname, "/jobs/:id/pause");
  if (method === "POST" && pauseMatch) {
    assertJobAccess(scope, getJob(pauseMatch.id!));
    const job = pauseJob(pauseMatch.id!);
    json(res, 200, { job });
    return true;
  }

  if (await handleJobResume(context, runtime)) return true;
  if (await handleJobBatch(context, runtime)) return true;
  return handleJobCombine(context, runtime);
}
