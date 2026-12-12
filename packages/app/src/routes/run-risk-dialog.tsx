import { useRef } from "react";
import type { ProductRunRiskReview } from "@relay/product/run-journey";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@relay/ui-react/components/dialog";

const effectLabels: Record<ProductRunRiskReview["externalEffects"][number], string> = {
  communication: "Send a message",
  purchase: "Make a purchase",
  "account-mutation": "Change an account",
  "data-deletion": "Delete data",
  "permission-change": "Change permissions",
  installation: "Install an app",
  "external-app": "Open another app",
};

export function RunRiskDialog({
  review,
  testName,
  setup,
  disabled,
  onCancel,
  onConfirm,
}: {
  review: ProductRunRiskReview;
  testName: string;
  setup: string;
  disabled: boolean;
  onCancel(): void;
  onConfirm(): void;
}) {
  const submitted = useRef(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !submitted.current) onCancel();
      }}
    >
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>Allow this run?</DialogTitle>
          <DialogDescription className="break-words">
            <strong className="text-foreground">{testName}</strong> · {setup}
          </DialogDescription>
        </DialogHeader>
        <div className="grid max-h-[50vh] gap-3 overflow-y-auto break-words">
          {review.reasons.map((reason) => (
            <p key={reason}>{reason}</p>
          ))}
          {review.externalEffects.length ? (
            <div>
              <p className="font-medium">This test may</p>
              <ul className="list-disc pl-5">
                {review.externalEffects.map((effect) => (
                  <li key={effect}>{effectLabels[effect]}</li>
                ))}
              </ul>
            </div>
          ) : null}
          {review.cleanupRequired ? (
            <p>After the run, restore any changes to the app or device.</p>
          ) : null}
          <p className="text-muted-foreground">Your approval applies to this run only.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>
            Cancel
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              if (submitted.current) return;
              submitted.current = true;
              onConfirm();
            }}
          >
            Allow and run once
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
