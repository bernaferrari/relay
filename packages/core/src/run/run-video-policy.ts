import { usesVerificationPhone } from "../session/session-verification-phones.js";
import type { RunEvidenceHandle } from "./run-evidence.js";
import type { TestJob } from "../session/session.js";
import { automaticVideoAllowed } from "../evidence/evidence-policy.js";

/** Legacy campaign Runs used screenshots alone. Explicit full mode requests
 * video even when the Run also has individual screenshot review checkpoints. */
export function runVideoAllowed(
  job: Pick<TestJob, "evidencePolicy" | "recipeSnapshot" | "recipeGraph">,
): boolean {
  return (
    !usesVerificationPhone(job) &&
    automaticVideoAllowed(job.evidencePolicy) &&
    (job.evidencePolicy.mode === "full" ||
      !job.recipeSnapshot?.steps.some((step) => Boolean(step.check)))
  );
}

/** A person completes sign-in directly on the primary target. Continuous
 * collectors cannot separate that interval safely, even in full mode. */
export function protectVerificationSession(job: TestJob, handle: RunEvidenceHandle) {
  if (!usesVerificationPhone(job)) return false;
  for (const name of ["video", "logs", "network", "audio", "crash", "performance"] as const) {
    const record = handle.manifest.channels[name];
    record.status = "redacted";
    record.redactions = 1;
    record.message = "Continuous collection is off for phone verification.";
  }
  return true;
}
