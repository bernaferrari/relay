/** A public inventory label for the human operator. Never accept a number,
 * challenge code, interpolated variable or account address as the reservation. */
export function isVerificationPhoneAlias(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z][a-z0-9-]{0,47}$/.test(value) &&
    (value.match(/\d/g)?.length ?? 0) <= 3
  );
}

type Checkpoint = {
  verificationPhone?: unknown;
  reason?: unknown;
  verifyAfter?: {
    condition?: unknown;
    target?: { identifier?: unknown; ref?: unknown; label?: unknown; text?: unknown };
  };
  optional?: unknown;
};

export const phoneCheckpointMessage =
  "Choose a public phone alias such as lab-east, use authentication or verification, and require a visible signed-in control after resuming.";

export function validPhoneCheckpoint(step: Checkpoint): boolean {
  if (step.verificationPhone === undefined) return true;
  const target = step.verifyAfter?.target;
  return (
    isVerificationPhoneAlias(step.verificationPhone) &&
    (step.reason === "authentication" || step.reason === "verification") &&
    !step.optional &&
    (step.verifyAfter?.condition === undefined || step.verifyAfter.condition === "visible") &&
    !!target &&
    [target.identifier, target.ref, target.label, target.text].some(
      (value) => typeof value === "string" && value.trim().length > 0,
    )
  );
}
