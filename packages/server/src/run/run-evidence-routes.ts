import {
  buildRunStory,
  compareEvidenceMetrics,
  loadRunEvidence,
  extractEvidenceMetrics,
  aggregateNativeResolutionMetrics,
  listPersistedRuns,
  buildPlayerManifest,
  replayPersistedRunOffline,
  analyzeTracePack,
  exportTracePack,
  exportWalkthroughPack,
  runArtifactFile,
  type PersistedRun,
} from "@relay/core";
import { playerMapForRuns } from "./run-player-map.js";
import { handleRunPanelRoute } from "./run-panel-routes.js";
import { sendHumanInterventionReproofEvidence } from "../human-intervention-reproof-evidence.js";
import { parseRouteOperationInput } from "../operations.js";
import { recordAudit } from "../security.js";
import { HttpError, json, matchPath } from "../http.js";
import {
  resolvePlayerAppMapId,
  assertJoinedRunSharesAppMap,
  joinedRunIds,
  streamVideo,
} from "./run-route-evidence.js";
import type { RunRouteContext } from "./run-routes.js";
import { runVisibleToScope, loadScopedRun } from "./run-access.js";

export async function handleRunEvidenceRoute(context: RunRouteContext): Promise<boolean> {
  const { method, pathname, url, request, response, scope } = context;
  const signalsMatch = matchPath(pathname, "/runs/:id/signals");
  const humanReproofEvidenceMatch = matchPath(
    pathname,
    "/runs/:id/human-intervention-reproof/evidence/:sha256",
  );
  if (method === "GET" && humanReproofEvidenceMatch) {
    const run = await loadScopedRun(humanReproofEvidenceMatch.id!, scope);
    await sendHumanInterventionReproofEvidence({
      response,
      artifacts: run.artifacts,
      sha256: humanReproofEvidenceMatch.sha256!,
    });
    recordAudit(scope, {
      action: "run.human-intervention-reproof.evidence.read",
      resource: `${run.id}:${humanReproofEvidenceMatch.sha256}`,
      result: "allow",
    });
    return true;
  }
  const evidenceMatch = matchPath(pathname, "/runs/:id/evidence");
  if (method === "GET" && evidenceMatch) {
    const input = parseRouteOperationInput("run.evidence.get", url, { runId: evidenceMatch.id! });
    const run = await loadScopedRun(input.runId, scope);
    const testStepId = input.testStepId?.trim() || undefined;
    json(response, 200, {
      evidence: await loadRunEvidence(run, {
        limit: input.limit ?? 500,
        includeBodies: input.includeBodies ?? false,
        ...(testStepId ? { testStepId } : {}),
      }),
    });
    return true;
  }

  if (method === "GET" && signalsMatch) {
    const run = await loadScopedRun(signalsMatch.id!, scope);
    if (!run.evidence) {
      json(response, 200, { metrics: [], signals: [], reason: "evidence manifest unavailable" });
      return true;
    }
    const metrics = extractEvidenceMetrics(run.evidence, {
      targetProfileId: run.targetProfile?.id,
      appVersion: run.appVersion,
    });
    const history = (await listPersistedRuns(100))
      .filter(
        (candidate) =>
          candidate.id !== run.id &&
          candidate.action === run.action &&
          runVisibleToScope(scope, candidate),
      )
      .flatMap((candidate) =>
        candidate.evidence
          ? [
              extractEvidenceMetrics(candidate.evidence, {
                targetProfileId: candidate.targetProfile?.id,
                appVersion: candidate.appVersion,
              }),
            ]
          : [],
      );
    json(response, 200, { metrics, signals: compareEvidenceMetrics(metrics, history) });
    return true;
  }

  const nativeResolutionMatch = matchPath(pathname, "/runs/:id/native-resolution");
  if (method === "GET" && nativeResolutionMatch) {
    const run = await loadScopedRun(nativeResolutionMatch.id!, scope);
    recordAudit(scope, {
      action: "run.native-resolution.read",
      resource: run.id,
      result: "allow",
    });
    json(response, 200, {
      nativeResolution: aggregateNativeResolutionMetrics(run.artifacts ?? []),
    });
    return true;
  }

  const storyMatch = matchPath(pathname, "/runs/:id/story");
  if (method === "GET" && storyMatch) {
    const run = await loadScopedRun(storyMatch.id!, scope);
    json(response, 200, { story: buildRunStory(run) });
    return true;
  }

  if (await handleRunPanelRoute(context, loadScopedRun)) return true;
  const player = matchPath(pathname, "/runs/:id/player-manifest");
  const pack = matchPath(pathname, "/runs/:id/walkthrough-pack");
  const playback = player ?? pack;
  if (method === "GET" && playback) {
    const run = await loadScopedRun(playback.id!, scope);
    const appMapId = resolvePlayerAppMapId(run, url);
    const runs: PersistedRun[] = [run];
    for (const extraId of joinedRunIds(url, run.id)) {
      const extra = await loadScopedRun(extraId, scope);
      assertJoinedRunSharesAppMap(extra, appMapId);
      runs.push(extra);
    }
    const map = await playerMapForRuns({ projectId: scope.projectId, appMapId, runs });
    const input = { map, runs, now: run.queuedAt };
    json(
      response,
      200,
      player
        ? { manifest: buildPlayerManifest(input) }
        : { pack: await exportWalkthroughPack(input) },
    );
    return true;
  }
  const offlineReplayMatch = matchPath(pathname, "/runs/:id/replay-offline");
  if (method === "GET" && offlineReplayMatch) {
    const run = await loadScopedRun(offlineReplayMatch.id!, scope);
    json(response, 200, { report: replayPersistedRunOffline(run) });
    return true;
  }

  const tracePackMatch = matchPath(pathname, "/runs/:id/trace-pack");
  if (method === "GET" && tracePackMatch) {
    const run = await loadScopedRun(tracePackMatch.id!, scope);
    const tracePack = await exportTracePack(run);
    json(response, 200, { tracePack, analysis: analyzeTracePack(tracePack) });
    return true;
  }

  const videoMatch = matchPath(pathname, "/runs/:id/video/:file");
  if (method === "GET" && videoMatch) {
    const run = await loadScopedRun(videoMatch.id!, scope);
    const file = runArtifactFile(run.dir, "video", videoMatch.file!);
    if (!file) throw new HttpError(404, "Video not found");
    await streamVideo(request, response, file);
    return true;
  }

  return false;
}
