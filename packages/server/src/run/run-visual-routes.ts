import {
  readVisualBaselineFrame,
  runsRoot,
  compareVisualBaseline,
  getVisualBaseline,
  getVisualComparisonPolicy,
  reviewVisualComparison,
  updateVisualComparisonPolicy,
  VISUAL_REVIEW_ACTIONS,
  visualTargetKey,
} from "@relay/core";
import {
  CORS_HEADERS,
  HttpError,
  json,
  matchPath,
  parseJsonBody,
  parseJsonOperationInput,
} from "../http.js";
import { guardVisualVerification } from "./run-visual-verification.js";
import type { RunRouteContext } from "./run-routes.js";
import { loadScopedRun, reviewActor } from "./run-access.js";

export async function handleRunVisualRoute(context: RunRouteContext): Promise<boolean> {
  const { method, pathname, request, response, scope } = context;
  const visualPolicyMatch = matchPath(pathname, "/runs/:id/visual-policy");
  if (visualPolicyMatch) {
    const run = await loadScopedRun(visualPolicyMatch.id!, scope);
    if (method === "GET") {
      json(response, 200, { policy: await getVisualComparisonPolicy(runsRoot(), run) });
      return true;
    }
    if (method === "PUT") {
      const visualUrl = new URL(request.url ?? pathname, "http://relay.local");
      const body = await parseJsonOperationInput(request, "run.visual-policy.update", visualUrl, {
        runId: visualPolicyMatch.id!,
      });
      return guardVisualVerification(async () => {
        const policy = await updateVisualComparisonPolicy(runsRoot(), run, {
          expectedRevision: body.expectedRevision,
          changeThreshold: body.changeThreshold,
          pixelThreshold: body.pixelThreshold,
          regions: body.regions,
          actor: reviewActor(context),
        });
        const comparison = await compareVisualBaseline(runsRoot(), run);
        json(response, 200, { policy, comparison });
      });
    }
  }

  const visualBaselineFrameMatch = matchPath(pathname, "/runs/:id/visual-baseline-frame/:index");
  if (method === "GET" && visualBaselineFrameMatch) {
    const run = await loadScopedRun(visualBaselineFrameMatch.id!, scope);
    const baseline = await getVisualBaseline(
      runsRoot(),
      run.action,
      visualTargetKey(run),
      run.projectId ?? "local",
    );
    const frameIndex = Number(visualBaselineFrameMatch.index);
    const buffer = baseline
      ? await readVisualBaselineFrame(runsRoot(), baseline.id, frameIndex)
      : null;
    if (!buffer) throw new HttpError(404, "Approved baseline frame not found");
    response.writeHead(200, {
      "Content-Type": "image/png",
      "Content-Length": buffer.byteLength,
      "Cache-Control": "private, max-age=3600",
      ...CORS_HEADERS,
    });
    response.end(buffer);
    return true;
  }

  const visualMatch = matchPath(pathname, "/runs/:id/visual-baseline");
  if (visualMatch) {
    const run = await loadScopedRun(visualMatch.id!, scope);
    if (method === "GET") {
      return guardVisualVerification(async () =>
        json(response, 200, { comparison: await compareVisualBaseline(runsRoot(), run) }),
      );
    }
    if (method === "POST") {
      const body = (await parseJsonBody(request)) as { action?: unknown; note?: unknown };
      if (body.action !== "approve-new-baseline") {
        throw new HttpError(
          400,
          "Visual baseline approval must be an explicit approve-new-baseline review action",
          {
            code: "VISUAL_REVIEW_ACTION_REQUIRED",
            recovery:
              "Send action=approve-new-baseline, or use the visual-review operation for another decision.",
          },
        );
      }
      return guardVisualVerification(async () => {
        const comparison = await compareVisualBaseline(runsRoot(), run);
        const reviewed = await reviewVisualComparison(runsRoot(), run, {
          comparisonId: comparison.id,
          action: "approve-new-baseline",
          actor: reviewActor(context),
          ...(typeof body.note === "string" ? { note: body.note } : {}),
        });
        json(response, 200, { comparison, ...reviewed });
      });
    }
  }

  const visualComparisonMatch = matchPath(pathname, "/runs/:id/visual-comparison");
  if (method === "POST" && visualComparisonMatch) {
    const run = await loadScopedRun(visualComparisonMatch.id!, scope);
    await parseJsonBody(request);
    return guardVisualVerification(async () =>
      json(response, 200, { comparison: await compareVisualBaseline(runsRoot(), run) }),
    );
  }

  const visualReviewMatch = matchPath(pathname, "/runs/:id/visual-review");
  if (method === "POST" && visualReviewMatch) {
    const run = await loadScopedRun(visualReviewMatch.id!, scope);
    const body = (await parseJsonBody(request)) as {
      comparisonId?: unknown;
      action?: unknown;
      note?: unknown;
    };
    if (typeof body.comparisonId !== "string" || !body.comparisonId.trim()) {
      throw new HttpError(400, "comparisonId is required", {
        code: "VISUAL_COMPARISON_ID_REQUIRED",
        recovery: "Run visual comparison first and pass its comparison ID.",
      });
    }
    if (!VISUAL_REVIEW_ACTIONS.includes(body.action as (typeof VISUAL_REVIEW_ACTIONS)[number])) {
      throw new HttpError(400, "Unknown visual review action", {
        code: "VISUAL_REVIEW_ACTION_INVALID",
        recovery: `Choose one of: ${VISUAL_REVIEW_ACTIONS.join(", ")}.`,
      });
    }
    return guardVisualVerification(async () =>
      json(
        response,
        200,
        await reviewVisualComparison(runsRoot(), run, {
          comparisonId: body.comparisonId as string,
          action: body.action as (typeof VISUAL_REVIEW_ACTIONS)[number],
          actor: reviewActor(context),
          ...(typeof body.note === "string" ? { note: body.note } : {}),
        }),
      ),
    );
  }

  return false;
}
