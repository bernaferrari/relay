import { constants } from "node:fs";
import { lstat, open } from "node:fs/promises";
import { join } from "node:path";

export type QuarantineEntry = { caseId: string; owner: string; reason: string; expiresAt: number };
const filename = "relay.quarantine.json";
const maximumAge = 30 * 86400000;
const limit = 128 * 1024;

async function source(root: string) {
  if (!(await lstat(root)).isDirectory()) throw Error();
  const file = await open(
    join(root, filename),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!file) return;
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > limit) throw Error();
    // Bound reads even if a concurrent writer grows the file after stat().
    const buffer = Buffer.alloc(before.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const after = await file.stat();
    if (offset !== before.size || after.size !== before.size || after.ctimeMs !== before.ctimeMs)
      throw Error();
    return new TextDecoder("utf8", { fatal: true }).decode(buffer.subarray(0, offset));
  } finally {
    await file.close();
  }
}

function record(value: unknown, fields: string[]): value is Record<string, unknown> {
  return (
    !!value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every((key) => Object.hasOwn(value, key))
  );
}

/** Return the reviewed policy, including expired entries for history. Only a
 * strictly future expiresAt can affect the assessment at decision time. */
export async function readQuarantine(
  projectRoot: string,
  caseIds: readonly string[],
  now = Date.now(),
): Promise<QuarantineEntry[]> {
  let text: string | undefined;
  try {
    text = await source(projectRoot);
  } catch {
    throw Error("Cannot read relay.quarantine.json. Use a regular UTF-8 file of at most 128 KiB.");
  }
  if (text === undefined) return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw Error("Invalid JSON in relay.quarantine.json.");
  }
  if (
    !record(value, ["version", "entries"]) ||
    value.version !== 1 ||
    !Array.isArray(value.entries) ||
    value.entries.length > 256 ||
    !Number.isSafeInteger(now) ||
    now < 0 ||
    // No allowed string contains a colon. Extra separators mean duplicate
    // keys that JSON.parse would otherwise silently overwrite.
    text.split(":").length !== 3 + 4 * value.entries.length
  )
    throw Error("Invalid relay.quarantine.json. Expected version 1 with up to 256 exact entries.");
  const remaining = new Set(caseIds);
  return value.entries.map((entry: unknown): QuarantineEntry => {
    if (!record(entry, ["caseId", "owner", "reason", "expiresAt"]))
      throw Error("Invalid quarantine entry fields.");
    const { caseId, owner, reason, expiresAt } = entry;
    if (
      typeof caseId !== "string" ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(caseId) ||
      !remaining.delete(caseId)
    )
      throw Error("Quarantine requires a unique case ID from the current inventory.");
    if (
      typeof owner !== "string" ||
      owner.length > 48 ||
      !/^team-[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(owner) ||
      typeof reason !== "string" ||
      !/^[A-Z][A-Z0-9]{1,11}-[1-9][0-9]{0,9}$/.test(reason)
    )
      throw Error("Quarantine requires a team alias and an issue code.");
    if (
      typeof expiresAt !== "number" ||
      !Number.isSafeInteger(expiresAt) ||
      expiresAt <= 0 ||
      expiresAt > now + maximumAge
    )
      throw Error(
        "Quarantine expiry must be a positive Unix timestamp in milliseconds and at most 30 days ahead.",
      );
    return { caseId, owner, reason, expiresAt };
  });
}
