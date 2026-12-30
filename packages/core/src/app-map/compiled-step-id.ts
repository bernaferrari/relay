import { createHash } from "node:crypto";
/** Generated step identities share the public Recipe validation membrane.
 * Preserve readable IDs when they fit and collapse long App Map entity IDs
 * to a stable digest instead of emitting a plan that cannot be executed. */
export function compiledAppMapStepId(prefix: string, sourceId: string): string {
  const candidate = `${prefix}-${sourceId}`;
  if (/^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/u.test(candidate)) return candidate;
  const digest = createHash("sha256").update(sourceId, "utf8").digest("hex").slice(0, 24);
  return `${prefix}-${digest}`;
}
