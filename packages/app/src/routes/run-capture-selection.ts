import { destIdentityReviewItems } from "@relay/protocol";
import type { ProductRunReportOverview, ReportEvidenceItem } from "../data/run-product-service";

/** Keep destination evidence separate from incidental frames after the checkpoint. */
export function selectRunCaptureFrames(
  report: ProductRunReportOverview,
  requestedCapture?: number,
) {
  const allFrames =
    report.evidence
      .find((section) => section.id === "screenshot")
      ?.items.filter((item) => item.media) ?? [];
  const reviewItems = destIdentityReviewItems(report.captureReview?.items ?? []);
  // A failed run may have diagnostic frames but no reviewable checkpoints.
  // Keep that evidence available without pretending it met a planned check.
  if (
    allFrames.length &&
    reviewItems.length &&
    reviewItems.every((item) => item.status === "missing")
  ) {
    const listedFrames = groupDiagnosticFrames(allFrames);
    return {
      reviewItems,
      destFrames: [],
      listedFrames,
      reviewMode: false,
      selectedCapture: Math.min(
        requestedCapture ??
          Math.max(
            0,
            listedFrames.findIndex((item) => item.tone === "critical"),
          ),
        listedFrames.length - 1,
      ),
      selectedReview: undefined,
    };
  }
  const destFrameIds = new Set(
    reviewItems.flatMap((item) => (item.framePath ? [item.framePath] : [])),
  );
  const leftoverFrameIds = (() => {
    if (!destFrameIds.size) return new Set<string>();
    const leftover = new Set<string>();
    let seenDest = false;
    for (const item of allFrames) {
      if (destFrameIds.has(item.id)) {
        seenDest = true;
        continue;
      }
      if (seenDest) leftover.add(item.id);
    }
    return leftover;
  })();
  const destFrames = destFrameIds.size
    ? allFrames.filter((item) => destFrameIds.has(item.id))
    : allFrames;
  const listedFrames = leftoverFrameIds.size
    ? allFrames.filter((item) => !leftoverFrameIds.has(item.id))
    : allFrames;
  const reviewMode = reviewItems.length > 0;
  const selectedCapture = Math.min(
    requestedCapture ?? 0,
    Math.max(0, (reviewMode ? reviewItems.length : listedFrames.length) - 1),
  );
  const selectedReview = reviewItems[selectedCapture];
  return { reviewItems, destFrames, listedFrames, reviewMode, selectedCapture, selectedReview };
}

// Group consecutive identical diagnostic images only. Keep authored review
// items, original trace paths, and a return to the same screen later in a run.
function groupDiagnosticFrames(frames: readonly ReportEvidenceItem[]) {
  const result: ReportEvidenceItem[] = [];
  for (let index = 0; index < frames.length; index++) {
    let primary = frames[index]!;
    if (!primary.imageSha256 || frames[index + 1]?.imageSha256 !== primary.imageSha256) {
      result.push(primary);
      continue;
    }
    const titles = new Set([primary.title]);
    const digest = primary.imageSha256;
    while (frames[index + 1]?.imageSha256 === digest) {
      const next = frames[++index]!;
      if (next.tone === "critical") primary = next;
      titles.add(next.title);
    }
    result.push({ ...primary, title: [...titles].join(" · ") });
  }
  return result;
}
