import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

export function bundleDesktopRecorder(arch = process.arch) {
  if (process.platform !== "darwin") return;
  const root = fileURLToPath(new URL("../", import.meta.url));
  const output = join(root, "out/recorder");
  mkdirSync(output, { recursive: true });
  execFileSync(
    "/usr/bin/xcrun",
    [
      "swiftc",
      "-swift-version",
      "5",
      "-O",
      "-target",
      (arch === "x64" ? "x86_64" : "arm64") + "-apple-macosx13.0",
      join(root, "native/DesktopRecorder.swift"),
      "-o",
      join(output, "relay-desktop-recorder"),
    ],
    { stdio: "inherit" },
  );
}
