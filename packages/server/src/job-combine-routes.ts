import { sendCombineExport } from "./combine/combine-export-download.js";
import {
  analyzeCombineEvidenceBatch,
  triageEvidenceReport,
  captureReviewQueueForPersistedPlan,
  CaptureReviewError,
  reviewPersistedPlanCaptures,
  runsRoot,
} from "@relay/core";
import { handleCombineStartRoute } from "./combine/combine-start-route.js";
import { HttpError, json, matchPath, parseJsonBody } from "./http.js";
import { recordAudit, resolveCommandActor } from "./security.js";
import { handleCombineCampaignRoute } from "./combine/combine-campaign-routes.js";
import {
  CAPTURE_REVIEW_ACTIONS,
  parsePlanCaptureReviewFilter,
  type CaptureReviewAction,
} from "@relay/protocol";
import type { JobRouteContext, JobRouteRuntime } from "./job-routes.js";

export async function handleJobCombine(
  context: JobRouteContext,
  runtime: JobRouteRuntime,
): Promise<boolean> {
  const { method, pathname, url, request: req, response: res, scope } = context;
  if (method === "POST" && pathname === "/jobs/combine") {
    await handleCombineStartRoute({ request: req, response: res, scope, runtime });
    return true;
  }

  if (await handleCombineCampaignRoute({ ...context, runtime })) return true;

  const optionExportMatch = matchPath(pathname, "/jobs/combine/:batchId/export");
  if (method === "GET" && optionExportMatch) {
    await sendCombineExport({
      request: req,
      response: res,
      scope,
      batchId: optionExportMatch.batchId!,
      archive: url.searchParams.get("download") === "archive",
    });
    return true;
  }

  const combineAnalysisMatch = matchPath(pathname, "/jobs/combine/:batchId/analysis");
  if (method === "GET" && combineAnalysisMatch) {
    try {
      const report = await analyzeCombineEvidenceBatch(combineAnalysisMatch.batchId!);
      json(
        res,
        200,
        url.searchParams.get("triage") === "jev"
          ? { ...report, jevTriage: await triageEvidenceReport(report) }
          : report,
      );
    } catch (error) {
      throw new HttpError(404, error instanceof Error ? error.message : String(error));
    }
    return true;
  }

  const combineCaptureReviewMatch = matchPath(pathname, "/jobs/combine/:batchId/capture-review");
  if (method === "GET" && combineCaptureReviewMatch) {
    json(res, 200, {
      queue: await captureReviewQueueForPersistedPlan(
        combineCaptureReviewMatch.batchId!,
        parsePlanCaptureReviewFilter({
          pending: url.searchParams.get("pending") ?? undefined,
          screen: url.searchParams.get("screen") ?? undefined,
          device: url.searchParams.get("device") ?? undefined,
          account: url.searchParams.get("account") ?? undefined,
        }),
        scope.projectId,
      ),
    });
    return true;
  }
  if (method === "POST" && combineCaptureReviewMatch) {
    const body = (await parseJsonBody(req)) as {
      action?: unknown;
      items?: unknown;
      pending?: unknown;
      screen?: unknown;
      device?: unknown;
      account?: unknown;
    };
    if (!CAPTURE_REVIEW_ACTIONS.includes(body.action as CaptureReviewAction)) {
      throw new HttpError(400, "Unknown capture review action", {
        code: "CAPTURE_REVIEW_ACTION_INVALID",
        recovery: `Choose one of: ${CAPTURE_REVIEW_ACTIONS.join(", ")}. Accept as reference explicitly governs later Runs.`,
      });
    }
    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new HttpError(400, "items must list the exact screenshots to review", {
        code: "CAPTURE_REVIEW_ITEMS_REQUIRED",
        recovery:
          "Pass the selected runId, captureId, and imageSha256 list from the Plan captures panel.",
      });
    }
    const captureReviewAction = body.action as CaptureReviewAction;
    const actor = resolveCommandActor(req.headers, scope);
    const filter = parsePlanCaptureReviewFilter(body);
    try {
      const reviewed = await reviewPersistedPlanCaptures(
        runsRoot(),
        combineCaptureReviewMatch.batchId!,
        {
          action: captureReviewAction,
          actor: { id: actor.actorId, kind: actor.actorKind },
          items: body.items as Array<{
            runId: string;
            captureId: string;
            imageSha256?: string;
            action?: CaptureReviewAction;
            note?: string;
            expectedReviewVersion?: number;
          }>,
          ...(filter ? { filter } : {}),
        },
        scope.projectId,
      );
      recordAudit(scope, {
        action: `job.combine.capture.review.apply.${captureReviewAction}`,
        resource: combineCaptureReviewMatch.batchId!,
        result: "allow",
      });
      json(res, 200, reviewed);
    } catch (error) {
      if (error instanceof CaptureReviewError) {
        const status =
          error.code === "CAPTURE_REVIEW_ACTOR_REQUIRED"
            ? 403
            : error.code === "CAPTURE_REVIEW_MISSING" || error.code === "CAPTURE_REVIEW_CONFLICT"
              ? 409
              : 400;
        throw new HttpError(status, error.message, { code: error.code, recovery: error.recovery });
      }
      throw error;
    }
    return true;
  }

  return false;
}
