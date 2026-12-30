import { useRef, useState } from "react";
import { type ProductRunReportOverview } from "../data/run-product-service";
import { selectRunCaptureFrames } from "./run-capture-selection";
import {
  type CaptureReviewAction,
  type CaptureReviewItem,
  captureReviewQueueItemKey,
} from "@relay/protocol";

type Report = ProductRunReportOverview;

export type CaptureReviewProps = {
  report: Report;
  captureIndex?: number;
  onCaptureChange?(index: number): void;
  onReviewCapture?(input: {
    captureId: string;
    action: CaptureReviewAction;
    imageSha256?: string;
    note?: string;
    expectedReviewVersion?: number;
  }): Promise<void>;
};

export function useRunCaptureReview({
  report,
  captureIndex,
  onCaptureChange,
  onReviewCapture,
}: CaptureReviewProps) {
  const [localCapture, setLocalCapture] = useState<number>();
  const [showMasks, setShowMasks] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const reviewInFlight = useRef(false);
  const [reviewedItemKeys, setReviewedItemKeys] = useState<string[]>([]);
  const [reviewError, setReviewError] = useState<string>();
  const requestedCapture =
    captureIndex !== undefined && Number.isInteger(captureIndex) && captureIndex >= 0
      ? captureIndex
      : localCapture;
  const setSelectedCapture = (index: number) => {
    setLocalCapture(index);
    onCaptureChange?.(index);
  };
  const { reviewItems, destFrames, listedFrames, reviewMode, selectedCapture, selectedReview } =
    selectRunCaptureFrames(report, requestedCapture);
  const reviewCaptures = async (
    action: CaptureReviewAction,
    items: CaptureReviewItem[],
    note?: string,
  ) => {
    if (!onReviewCapture || reviewInFlight.current) return false;
    reviewInFlight.current = true;
    setReviewBusy(true);
    const saved: string[] = [];
    setReviewedItemKeys([]);
    setReviewError(undefined);
    try {
      for (const item of items) {
        await onReviewCapture({
          captureId: item.captureId,
          action,
          ...(item.imageSha256 ? { imageSha256: item.imageSha256 } : {}),
          ...(item.reviewVersion !== undefined
            ? { expectedReviewVersion: item.reviewVersion }
            : {}),
          ...(note ? { note } : {}),
        });
        saved.push(captureReviewQueueItemKey(item));
        setReviewedItemKeys([...saved]);
      }
      return true;
    } catch (error) {
      setReviewError(
        `${saved.length} of ${items.length} decisions saved. ${error instanceof Error ? error.message : "Save was not confirmed. Refresh before retrying."}`,
      );
      return false;
    } finally {
      reviewInFlight.current = false;
      setReviewBusy(false);
    }
  };
  const capture = reviewMode
    ? destFrames.find((item) => item.id === selectedReview?.framePath)
    : listedFrames[selectedCapture];
  return {
    showMasks,
    setShowMasks,
    reviewBusy,
    reviewedItemKeys,
    reviewError,
    setSelectedCapture,
    reviewItems,
    destFrames,
    listedFrames,
    reviewMode,
    selectedCapture,
    selectedReview,
    reviewCaptures,
    capture,
  };
}
