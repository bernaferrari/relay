/** Copy and sort public names at admission so later caller mutations cannot
 * change which resources a queued job acquires. */
export function workerResources(values: unknown): { exclusiveResources?: readonly string[] } {
  if (values === undefined) return {};
  if (!Array.isArray(values)) throw Error("Expected a list of shared worker resources.");
  const keys = new Set<string>();
  for (const value of values) {
    if (typeof value !== "string" || !/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]{0,47}$/.test(value))
      throw Error("Invalid shared worker resource.");
    keys.add(value);
  }
  return keys.size ? { exclusiveResources: [...keys].sort() } : {};
}
