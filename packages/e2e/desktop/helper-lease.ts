// Shared by the build owner and the E2E worker. No paths are taken from
// environment variables. An absent lease uses the ordinary Swift interpreter.
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import { join } from "node:path";

const base = "/private/tmp/relay-e2e-helper-";
const stamp = /^([a-f0-9]{32}-[A-Za-z0-9]{6})\.([a-f0-9]{64})\.([a-f0-9]{64})$/;

export const helperRoot = (suffix: string) => base + suffix;
export const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export function verifyDirectory(path: string) {
  const meta = lstatSync(path);
  if (
    !meta.isDirectory() ||
    meta.uid !== process.getuid?.() ||
    (meta.mode & 0o7777) !== 0o700 ||
    realpathSync.native(path) !== path
  )
    throw Error("The temporary desktop helper directory is unsafe.");
}

export function contents(path: string, binary = false) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(fd);
    if (
      !info.isFile() ||
      info.size < 1 ||
      info.size > (binary ? 16 : 1) * 1024 ** 2 ||
      (binary &&
        (info.nlink !== 1 || info.uid !== process.getuid?.() || (info.mode & 0o7777) !== 0o500))
    )
      throw Error("The temporary desktop helper has unsafe permissions or size.");
    const bytes = readFileSync(fd);
    if (bytes.length !== info.size) throw Error("Desktop helper changed while reading.");
    // swiftc emits a thin 64-bit Mach-O executable for the host. Do not
    // accept scripts, libraries, bundles or universal files through a lease.
    if (
      binary &&
      (bytes.length < 32 || bytes.readUInt32LE(0) !== 0xfeedfacf || bytes.readUInt32LE(12) !== 2)
    )
      throw Error("Expected a native desktop helper executable.");
    return bytes;
  } finally {
    closeSync(fd);
  }
}

export function desktopCommand(source: string, lease?: string) {
  if (lease === undefined) return { program: "/usr/bin/swift", args: [source] };
  const fields = stamp.exec(lease);
  if (!fields || fields[0] !== lease || process.platform !== "darwin")
    throw Error("Invalid desktop helper lease.");
  const folder = helperRoot(fields[1]);
  verifyDirectory(folder);
  const program = join(folder, "accessibility");
  if (digest(contents(source)) !== fields[2] || digest(contents(program, true)) !== fields[3])
    throw Error("The desktop helper or its source changed during the batch.");
  return { program, args: [] };
}
