import {
  runsRoot,
  reviewPersistedRun,
  reviewPersistedCapture,
  CaptureReviewError,
  RunReviewError,
} from "@relay/core";
import type { CaptureReviewAction } from "@relay/protocol";
import { CAPTURE_REVIEW_ACTIONS } from "@relay/protocol";
import { recordAudit } from "../security.js";
import { HttpError, json, matchPath, parseJsonBody } from "../http.js";
import type { RunRouteContext } from "./run-routes.js";
import { loadScopedRun, reviewActor } from "./run-access.js";

export async function handleRunReviewRoute(context: RunRouteContext): Promise<boolean> {
  const { method, pathname, request, response, scope } = context;
  const runReviewMatch = matchPath(pathname, "/runs/:id/review");
  if (method === "POST" && runReviewMatch) {
    const run = await loadScopedRun(runReviewMatch.id!, scope);
    const body = (await parseJsonBody(request)) as {
      action?: unknown;
      note?: unknown;
    };
    if (body.action !== "approve" && body.action !== "reject" && body.action !== "defer") {
      throw new HttpError(400, "Unknown run review action", {
        code: "RUN_REVIEW_ACTION_INVALID",
        recovery:
          "Choose action=approve to mark the check correct, action=reject to reject it, or action=defer to request another review without deciding it.",
      });
    }
    try {
      const reviewed = await reviewPersistedRun(runsRoot(), run, {
        action: body.action,
        actor: reviewActor(context),
        ...(typeof body.note === "string" ? { note: body.note } : {}),
      });
      recordAudit(scope, {
        action: `run.review.${body.action}`,
        resource: run.id,
        result: "allow",
      });
      json(response, 200, reviewed);
    } catch (error) {
      if (error instanceof RunReviewError) {
        const status =
          error.code === "RUN_REVIEW_NOT_FOUND"
            ? 404
            : error.code === "RUN_REVIEW_ACTOR_REQUIRED"
              ? 403
              : 409;
        throw new HttpError(status, error.message, { code: error.code, recovery: error.recovery });
      }
      throw error;
    }
    return true;
  }

  const captureReviewMatch = matchPath(pathname, "/runs/:id/capture-review");
  if (method === "POST" && captureReviewMatch) {
    const run = await loadScopedRun(captureReviewMatch.id!, scope);
    const body = (await parseJsonBody(request)) as {
      captureId?: unknown;
      action?: unknown;
      imageSha256?: unknown;
      note?: unknown;
      expectedReviewVersion?: unknown;
    };
    if (typeof body.captureId !== "string" || !body.captureId.trim()) {
      throw new HttpError(400, "captureId is required", {
        code: "CAPTURE_REVIEW_ID_REQUIRED",
        recovery: "Pass the captureId from the Run captures panel.",
      });
    }
    if (!CAPTURE_REVIEW_ACTIONS.includes(body.action as CaptureReviewAction)) {
      throw new HttpError(400, "Unknown capture review action", {
        code: "CAPTURE_REVIEW_ACTION_INVALID",
        recovery: `Choose one of: ${CAPTURE_REVIEW_ACTIONS.join(", ")}. Accept as reference explicitly governs later Runs.`,
      });
    }
    const captureReviewAction = body.action as CaptureReviewAction;
    try {
      const reviewed = await reviewPersistedCapture(runsRoot(), run, {
        captureId: body.captureId.trim(),
        action: captureReviewAction,
        actor: reviewActor(context),
        ...(typeof body.imageSha256 === "string" ? { imageSha256: body.imageSha256 } : {}),
        ...(typeof body.note === "string" ? { note: body.note } : {}),
        ...(typeof body.expectedReviewVersion === "number"
          ? { expectedReviewVersion: body.expectedReviewVersion }
          : {}),
      });
      recordAudit(scope, {
        action: `run.capture.review.${captureReviewAction}`,
        resource: run.id,
        result: "allow",
      });
      json(response, 200, reviewed);
    } catch (error) {
      if (error instanceof CaptureReviewError) {
        const status =
          error.code === "CAPTURE_REVIEW_NOT_FOUND"
            ? 404
            : error.code === "CAPTURE_REVIEW_ACTOR_REQUIRED"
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
