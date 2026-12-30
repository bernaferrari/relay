import { isObject } from "./recipe-validation-primitives.js";

const SECRET_NAME = /(password|passwd|secret|token|api[_-]?key|credential)/iu;
const SECRET_REFERENCE = /^(?:secret:[A-Za-z0-9_.:-]{1,120}|\{\{[A-Za-z0-9_.:-]+\}\})$/u;

/** A password-shaped name may be saved only as a reference, never as the value. */
export function assertStoredValueIsNotASecret(name: string, value: string, label: string): void {
  if (SECRET_NAME.test(name) && !SECRET_REFERENCE.test(value)) {
    throw new Error(`${label} must be a secret reference, not a stored value`);
  }
}

/** A password, token, or credential field. */
export function isSecretFieldTarget(target: unknown): boolean {
  if (!isObject(target)) return false;
  const hint = [target.label, target.text, target.identifier]
    .filter((item): item is string => typeof item === "string")
    .join(" ");
  return SECRET_NAME.test(hint);
}

export function isSecretReference(value: string): boolean {
  return SECRET_REFERENCE.test(value);
}

/** Typing into a password, token, or credential field must stay a reference. */
export function assertSecretFieldText(target: unknown, text: string, label: string): void {
  if (isSecretFieldTarget(target) && !isSecretReference(text)) {
    throw new Error(`${label} must be a secret reference, not a stored value`);
  }
}
