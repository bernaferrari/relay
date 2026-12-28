import * as z from "zod/v4";

/** A public inventory label. Never accept a number, challenge code,
 * interpolated variable or account address as the reservation. */
export function isVerificationPhoneAlias(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^[a-z][a-z0-9-]{0,47}$/.test(value) &&
    (value.match(/\d/g)?.length ?? 0) <= 3
  );
}

// The only persisted parameters for a synthetic challenge are public control
// labels from the staging app. Reject variables and accidental pasted values.
export function isLabSmsLabel(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 128 || value.trim() !== value) return false;
  const normalized = value.normalize("NFKC");
  return (
    /\p{L}/u.test(normalized) &&
    !/[$@{}\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]|^secret:/iu.test(normalized) &&
    (normalized.match(/\p{Nd}/gu)?.length ?? 0) <= 3
  );
}

function labelKey(label: string): string {
  return label.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
}

export const labSmsSchema = z
  .strictObject({
    fieldLabel: z.string().refine(isLabSmsLabel),
    submitLabel: z.string().refine(isLabSmsLabel).optional(),
  })
  .refine(
    ({ fieldLabel, submitLabel }) =>
      submitLabel === undefined || labelKey(fieldLabel) !== labelKey(submitLabel),
    "Choose different labels for the code field and submit button.",
  );

export type LabSms = z.infer<typeof labSmsSchema>;

export function isLabSms(value: unknown): value is LabSms {
  return labSmsSchema.safeParse(value).success;
}

type Checkpoint = {
  verificationPhone?: unknown;
  labSms?: unknown;
  reason?: unknown;
  verifyAfter?: {
    condition?: unknown;
    target?: { identifier?: unknown; ref?: unknown; label?: unknown; text?: unknown };
  };
  optional?: unknown;
};

export const phoneCheckpointMessage =
  "Choose a public phone alias such as lab-east, use authentication or verification, and require a distinct visible signed-in control.";

export function validPhoneCheckpoint(step: Checkpoint): boolean {
  if (step.verificationPhone === undefined) return step.labSms === undefined;
  const target = step.verifyAfter?.target;
  if (
    !isVerificationPhoneAlias(step.verificationPhone) ||
    (step.reason !== "authentication" && step.reason !== "verification") ||
    step.optional ||
    (step.verifyAfter?.condition !== undefined && step.verifyAfter.condition !== "visible") ||
    !target
  )
    return false;

  const proof = [target.identifier, target.label, target.text];
  if (step.labSms === undefined) {
    return [...proof, target.ref].some(
      (value) => typeof value === "string" && value.trim().length > 0,
    );
  }
  // Recorded selectors may include a transient ref. Require another signal
  // for automatic checks because refs can be recycled on the next screen.
  if (!isLabSms(step.labSms)) return false;
  const controls = [labelKey(step.labSms.fieldLabel), labelKey(step.labSms.submitLabel ?? "")];
  return (
    proof.some((value) => value !== undefined) &&
    proof.every(
      (value) =>
        value === undefined || (isLabSmsLabel(value) && !controls.includes(labelKey(value))),
    ) &&
    (target.ref === undefined ||
      (typeof target.ref === "string" && /^@e\d{1,12}$/u.test(target.ref)))
  );
}
