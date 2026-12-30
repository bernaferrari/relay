/** Lossless display text for values whose schema is intentionally open. */
export function unknownText(value: unknown): string {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value === null || value === undefined) return "";
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return Object.prototype.toString.call(value);
  }
}

export function unknownErrorText(error: unknown): string {
  return error instanceof Error ? error.message : unknownText(error) || "Unknown error";
}

export function unknownErrorMessage(error: unknown, fallback = "unknown error"): string {
  if (error instanceof Error && error.message.trim()) return error.message;
  if (typeof error === "string" && error.trim()) return error;
  if (error && typeof error === "object") {
    const record = error as { message?: unknown; code?: unknown; error?: unknown };
    if (typeof record.message === "string" && record.message.trim()) return record.message;
    if (typeof record.error === "string" && record.error.trim()) return record.error;
    if (typeof record.code === "string" && record.code.trim()) return record.code;
  }
  return fallback;
}
