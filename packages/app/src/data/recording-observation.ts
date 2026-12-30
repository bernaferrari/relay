import {
  recordingInputRecoveryMessage,
  type RecordingInputOutcome,
} from "./recording-input-outcome";

/** An applied observation clears the pause. Other manual observations keep
 * the authoritative explanation visible instead of the initial transport error. */
export function recordingObservation(outcome?: RecordingInputOutcome): {
  kind: RecordingInputOutcome["kind"];
  issue?: string;
} {
  if (!outcome || outcome.observed === "applied" || outcome.kind === "confirmed")
    return { kind: "confirmed" };
  const issue =
    outcome.observed === "not-observed" || outcome.observed === "uncertain"
      ? outcome.message
      : recordingInputRecoveryMessage(outcome);
  return { kind: outcome.kind, issue };
}
