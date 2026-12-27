import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute } from "node:path";

/** Explicit host configuration only. Avoid reading a relative project file, following a
 * symlink, or passing credential values to the renderer and tests via environment. */
export async function privateServerConfig(path: string): Promise<Record<string, unknown>> {
  if (!isAbsolute(path)) throw new Error("Expected an absolute server configuration path");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.size > 131_072 ||
      (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
    ) {
      throw new Error("Expected a private, owner-only server file");
    }
    const config: unknown = JSON.parse(await file.readFile("utf8"));
    if (!config || typeof config !== "object" || Array.isArray(config))
      throw new Error("Expected an object");
    return config as Record<string, unknown>;
  } finally {
    await file.close();
  }
}
