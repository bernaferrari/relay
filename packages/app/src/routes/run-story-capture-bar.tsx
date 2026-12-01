import { useState } from "react";
import { Button } from "@relay/ui-react/components/button";
import { Check, Flag } from "lucide-react";
import type { CaptureReviewItem, CaptureReviewAction } from "@relay/protocol";
import { ReferenceCompareLine } from "./reference-compare-dialog";

export function CaptureBar({
  item,
  runId,
  finishedAt,
  onReview,
}: {
  item: CaptureReviewItem;
  runId?: string;
  finishedAt?: number;
  onReview?(item: CaptureReviewItem, action: CaptureReviewAction): Promise<void> | void;
}) {
  const [busy, setBusy] = useState(false);
  const decide = async (action: CaptureReviewAction) => {
    setBusy(true);
    try {
      await onReview?.(item, action);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="grid w-full max-w-xl justify-items-center gap-2">
      {runId ? (
        <ReferenceCompareLine runId={runId} item={item} {...(finishedAt ? { finishedAt } : {})} />
      ) : null}
      {item.status === "pending" && onReview ? (
        <div className="flex gap-2">
          <Button size="sm" disabled={busy} onClick={() => void decide("accept")}>
            <Check aria-hidden="true" /> Looks correct
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("accept-as-reference")}
          >
            Accept as reference
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => void decide("report-issue")}
          >
            <Flag aria-hidden="true" /> Report issue
          </Button>
        </div>
      ) : null}
    </div>
  );
}
