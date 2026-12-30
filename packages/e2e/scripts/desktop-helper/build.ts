import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  contents,
  desktopCommand,
  digest,
  helperRoot,
  verifyDirectory,
} from "../../desktop/helper-lease.js";

export const source = resolve(import.meta.dirname, "../../desktop/accessibility.swift");

async function compile(folder: string, signal: AbortSignal) {
  // Wait for the compiler to exit before removing the directory, even on
  // cancellation. Never inherit executable lookup paths or Swift loader flags.
  return new Promise<boolean>((done) => {
    const child = spawn(
      "/usr/bin/swiftc",
      ["-Onone", "accessibility.swift", "-o", "accessibility"],
      {
        cwd: folder,
        stdio: "ignore",
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME, TMPDIR: folder },
        timeout: 90_000,
        killSignal: "SIGKILL",
        signal,
      },
    );
    let failed = false;
    child.once("error", () => {
      failed = true;
    });
    child.once("close", (code) => done(!failed && code === 0));
  });
}

type Batch = { lease?: string; setupMs: number };
export async function withDesktopHelper<T>(
  enabled: boolean,
  signal: AbortSignal,
  batch: (context: Batch) => Promise<T>,
): Promise<T> {
  signal.throwIfAborted();
  if (!enabled || process.platform !== "darwin") return batch({ setupMs: 0 });
  const start = performance.now();
  const folder = await mkdtemp(helperRoot(randomBytes(16).toString("hex") + "-"));
  try {
    verifyDirectory(folder);
    const bytes = contents(source);
    await writeFile(join(folder, "accessibility.swift"), bytes, { mode: 0o400, flag: "wx" });
    signal.throwIfAborted();
    const success = await compile(folder, signal);
    signal.throwIfAborted();
    const setupMs = Math.round(performance.now() - start);
    // Fallback is permitted only before a test is launched. A failing action
    // must not be attempted twice through two different launch mechanisms.
    if (!success) return await batch({ setupMs });
    const program = join(folder, "accessibility");
    await chmod(program, 0o500);
    const lease = [
      folder.slice(helperRoot("").length),
      digest(bytes),
      digest(contents(program, true)),
    ].join(".");
    desktopCommand(source, lease);
    signal.throwIfAborted();
    return await batch({ lease, setupMs });
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
