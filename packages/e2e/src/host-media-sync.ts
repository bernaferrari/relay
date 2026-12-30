import { constants } from "node:fs";
import { link, lstat, open, opendir, realpath, unlink, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { sha } from "./fleet-plan.js";
import { ensureHost, isHash } from "./host-model.js";

export const maxScreenshots = 128;
export const maxScreenshotBytes = 64 * 1024 * 1024;
const imageLimit = 8 * 1024 * 1024;
const manifestLimit = 16 * 1024;
const marker = /^([a-f0-9]{64})\.approved$/;
type Approval = { version: 1; plan: string; report: string; images: string[] };

function screenshot(data: Buffer) {
  return (
    data.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")) ||
    data.subarray(0, 3).equals(Buffer.from("ffd8ff", "hex"))
  );
}

async function privateRoot(path: string) {
  const root = resolve(path);
  const info = await lstat(root);
  ensureHost(
    info.isDirectory() &&
      !(info.mode & 0o077) &&
      (!process.getuid || info.uid === process.getuid()) &&
      root === (await realpath(root)),
    "Choose an existing private directory without symlinks.",
  );
  return root;
}

// Digest input on a bounded descriptor. Do not trust a directory listing to
// describe the file later opened, even on a private shared mount.
async function verified(path: string, hash: string, limit: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    ensureHost(
      stat.isFile() &&
        stat.nlink === 1 &&
        !(stat.mode & 0o077) &&
        (!process.getuid || stat.uid === process.getuid()) &&
        stat.size > 0 &&
        stat.size <= limit,
    );
    const data = Buffer.alloc(stat.size);
    for (let offset = 0; offset < data.length;) {
      const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
      ensureHost(bytesRead);
      offset += bytesRead;
    }
    ensureHost(sha(data) === hash);
    return data;
  } finally {
    await file.close();
  }
}

// Publish complete files once. Never replace a different publication, even
// with concurrent workers. The gateway ignores temporary names.
async function publish(root: string, name: string, bytes: Buffer, hash: string) {
  const tmp = join(root, ".staging-" + randomUUID());
  const path = join(root, name);
  await writeFile(tmp, bytes, { flag: "wx", mode: 0o600 });
  try {
    await link(tmp, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    await verified(path, hash, bytes.length);
  } finally {
    await unlink(tmp);
  }
}

// Called only by the explicit, human-reviewed screenshot staging command.
// No capture names, local paths, report contents or credentials enter a marker.
export async function approveScreenshots(root: string, approval: Approval) {
  const names = approval.images;
  ensureHost(names.length > 0 && names.length <= maxScreenshots);
  const bytes = Buffer.from(JSON.stringify(approval));
  const hash = sha(bytes);
  await publish(root, hash + ".approved", bytes, hash);
}

async function syncBatch(source: string, destination: string, hash: string) {
  const path = join(source, hash + ".approved");
  const approval = await verified(path, hash, manifestLimit);
  const batch: Approval = JSON.parse(approval.toString());
  ensureHost(
    batch?.version === 1 &&
      isHash(batch.plan) &&
      isHash(batch.report) &&
      Array.isArray(batch.images) &&
      batch.images.length > 0 &&
      batch.images.length <= maxScreenshots &&
      batch.images.every(isHash) &&
      new Set(batch.images).size === batch.images.length,
  );
  const images = [];
  let bytes = 0;
  for (const id of batch.images) {
    const name = [batch.plan, batch.report, id].join("-");
    const data = await verified(join(source, name), id, imageLimit);
    bytes += data.length;
    ensureHost(screenshot(data) && bytes <= maxScreenshotBytes);
    images.push({ name, data, id });
  }
  for (const item of images) await publish(destination, item.name, item.data, item.id);
  // Do not continuously republish successful batches after retention removes
  // a gateway copy. A crash before marking completion is safe to resume.
  await publish(source, hash + ".sent", approval, hash);
  await unlink(path);
  return { images: images.length, bytes };
}

export async function syncApproved(sourcePath: string, destinationPath: string) {
  const source = await privateRoot(sourcePath);
  const destination = await privateRoot(destinationPath);
  ensureHost(
    source !== destination &&
      !source.startsWith(destination + sep) &&
      !destination.startsWith(source + sep),
  );
  const results = { batches: 0, images: 0, bytes: 0, failed: 0 };
  for await (const entry of await opendir(source)) {
    const hash = marker.exec(entry.name)?.[1];
    if (!hash) continue;
    try {
      const result = await syncBatch(source, destination, hash);
      results.batches++;
      results.images += result.images;
      results.bytes += result.bytes;
    } catch {
      // Keep the approval pending. Never log local paths or file metadata.
      results.failed++;
    }
    if (results.batches + results.failed >= 8) break;
  }
  return results;
}
