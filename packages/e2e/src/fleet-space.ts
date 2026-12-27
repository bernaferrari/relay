import { lstat, statfs } from "node:fs/promises";
import { join } from "node:path";

export function minimumFreeMiB(value: string | undefined) {
  if (value === undefined) return undefined;
  if (!/^[1-9][0-9]{0,19}$/.test(value))
    throw Error(
      "Set RELAY_FLEET_MIN_FREE_MIB to a positive integer of at most 20 digits or unset it.",
    );
  return BigInt(value);
}

async function evidenceVolume(project: string) {
  // The first shard creates .relay. An existing directory can itself be a
  // mount point, in which case checking its parent would give a false reading.
  const path = join(project, ".relay");
  const info = await lstat(path).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  });
  if (!info) return project;
  if (!info.isDirectory()) throw Error("Expected a regular evidence directory.");
  return path;
}

async function requireSpace(
  role: "project evidence" | "run receipts",
  path: string,
  minimum: bigint,
) {
  let available: bigint;
  try {
    const volume = role === "project evidence" ? await evidenceVolume(path) : path;
    const info = await statfs(volume, { bigint: true });
    // Older Node releases report only bsize. Exclude blocks reserved for root.
    const size = info.frsize > 0n ? info.frsize : info.bsize;
    if (size <= 0n || info.bavail < 0n || info.bavail > info.blocks)
      throw Error("Invalid filesystem statistics.");
    available = (info.bavail * size) / 1048576n;
  } catch {
    throw Error("Cannot verify free space for " + role + ". Check the volume and permissions.");
  }
  if (available < minimum)
    throw Error(
      `Insufficient free space for ${role}. ${available} MiB available, ${minimum} MiB required. No new shard claimed.`,
    );
}

export async function checkFleetSpace(project: string, receipts: string, minimum: bigint) {
  await requireSpace("project evidence", project, minimum);
  await requireSpace("run receipts", receipts, minimum);
}
