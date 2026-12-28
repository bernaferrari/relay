import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { link, open, unlink, type FileHandle } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { HostTransaction } from "./host-storage.js";

const header = Buffer.from("RELAY-HOST-BACKUP 1\n");
const maxValue = 64 * 1024 * 1024;

function frame(keyBytes: number, valueBytes: number) {
  const bytes = Buffer.alloc(6);
  bytes.writeUInt16BE(keyBytes);
  bytes.writeUInt32BE(valueBytes, 2);
  return bytes;
}

// A versioned stream keeps memory bounded to one record and a sorted key
// list. The final frame is a zero key, the record count, then a SHA-256 sum.
export async function writeSnapshot(tx: HostTransaction, path: string) {
  const temp = join(dirname(path), ".relay-" + randomUUID() + ".tmp");
  const file = await open(temp, "wx", 0o600);
  const hash = createHash("sha256");
  async function emit(bytes: Buffer) {
    hash.update(bytes);
    await file.writeFile(bytes);
  }
  try {
    await emit(header);
    const keys = await tx.keys("");
    for (const key of keys) {
      const value = await tx.get(key);
      if (value === undefined) throw Error("Coordinator snapshot is inconsistent.");
      const data = Buffer.from(value);
      await emit(frame(key.length, data.length));
      await emit(Buffer.from(key));
      await emit(data);
    }
    await emit(frame(0, keys.length));
    await file.writeFile(hash.digest());
    await file.sync();
    await file.close();
    // Link only a complete, synced file. Unlike rename, an existing
    // destination, even a dangling symlink, always blocks publication.
    await link(temp, path);
  } finally {
    try {
      await file.close();
    } finally {
      await unlink(temp);
    }
  }
}

async function exact(file: FileHandle, size: number) {
  const result = Buffer.allocUnsafe(size);
  for (let offset = 0; offset < size;) {
    const { bytesRead } = await file.read(result, offset, size - offset, null);
    if (!bytesRead) throw Error("Truncated coordinator backup.");
    offset += bytesRead;
  }
  return result;
}

export async function restoreSnapshot(tx: HostTransaction, path: string) {
  if ((await tx.keys("")).length) throw Error("Restore requires an empty coordinator database.");
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile() || info.mode & 0o077 || (process.getuid && process.getuid() !== info.uid))
      throw Error("Provide a private coordinator backup file owned by this user, mode 0600.");
    const hash = createHash("sha256");
    const read = async (size: number) => {
      const bytes = await exact(file, size);
      hash.update(bytes);
      return bytes;
    };
    if (!(await read(header.length)).equals(header))
      throw Error("Unsupported coordinator backup version.");
    const decoder = new TextDecoder("utf8", { fatal: true, ignoreBOM: true });
    let previous = "";
    let count = 0;
    for (;;) {
      const lengths = await read(6);
      const keyBytes = lengths.readUInt16BE();
      const valueBytes = lengths.readUInt32BE(2);
      if (!keyBytes) {
        if (
          valueBytes !== count ||
          !(await exact(file, 32)).equals(hash.digest()) ||
          (await file.read(Buffer.alloc(1))).bytesRead !== 0
        )
          throw Error("Invalid coordinator backup count or checksum.");
        break;
      }
      if (keyBytes > 512 || valueBytes > maxValue)
        throw Error("Invalid coordinator backup record size.");
      const key = decoder.decode(await read(keyBytes));
      if (key <= previous) throw Error("Unsorted or duplicate coordinator backup record.");
      await tx.put(key, decoder.decode(await read(valueBytes)));
      count++;
      previous = key;
    }
    // A backup can predate side effects. Force the coordinator to reconcile
    // unfinished work before giving a worker any restored assignment.
    await tx.put("restored", "pending");
  } finally {
    await file.close();
  }
}
