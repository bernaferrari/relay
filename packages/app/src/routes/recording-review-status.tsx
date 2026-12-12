import { CheckCircle2 } from "lucide-react";

/** Show the consequence beside the work, including the frozen execution target. */
export function RecordingReviewStatus({
  stepCount,
  stepNumber,
  canApprove,
  runsBeforeSave,
  pendingAction,
  savePhase,
  deviceName,
  deviceDetail,
  replayOutcome,
  verificationSource,
}: {
  stepCount: number;
  stepNumber?: number;
  canApprove: boolean;
  runsBeforeSave: boolean;
  pendingAction?: "replay" | "edit" | "approve";
  savePhase?: "checking" | "saving";
  deviceName: string;
  deviceDetail?: string;
  replayOutcome?: string;
  verificationSource?: string;
}) {
  const verified = canApprove && !runsBeforeSave && !pendingAction && !savePhase;
  const label =
    pendingAction === "edit"
      ? "Saving step changes…"
      : pendingAction === "replay" || savePhase === "checking"
        ? `Running on ${deviceName}…`
        : pendingAction === "approve"
          ? "Saving test…"
          : canApprove && !runsBeforeSave
            ? verificationSource === "recording"
              ? "Recording verified"
              : "Replay passed"
            : replayOutcome === "failed"
              ? "Run failed"
              : replayOutcome === "cancelled"
                ? "Run cancelled"
                : runsBeforeSave
                  ? `Runs on ${deviceName}`
                  : undefined;
  if (!label) return null;
  return (
    <p
      className={`flex flex-wrap items-center gap-1.5 text-xs ${verified ? "text-success-foreground" : "text-muted-foreground"}`}
      role="status"
      aria-label="Recording status"
      title={
        verified
          ? `${verificationSource === "recording" ? "Recording" : "Replay"} verified on ${deviceName}. Ready to save.`
          : undefined
      }
    >
      {verified ? <CheckCircle2 className="size-3.5" aria-hidden="true" /> : null}
      <span>{label}</span>
      {verified && stepNumber && stepCount > 1 ? (
        <span className="whitespace-nowrap text-muted-foreground">
          {` · Step ${stepNumber} of ${stepCount}`}
        </span>
      ) : null}
      {runsBeforeSave && deviceDetail && deviceDetail !== deviceName ? (
        <span>· {deviceDetail}</span>
      ) : null}
    </p>
  );
}
