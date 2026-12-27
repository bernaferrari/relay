// Run from the generated project. The CUA app binding resolves by path,
// so give the test its own path as well as its own temporary user data.
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";

if (process.platform !== "darwin") throw Error("This replay requires macOS.");
const { app } = JSON.parse(await readFile("reviewed.json", "utf8"));
const installed = app.startsWith("/") ? app : "/Applications/Cursor.app";
const root = await mkdtemp(join(await realpath(tmpdir()), "relay-cua-"));
const copy = join(root, "Cursor.app");
try {
  execFileSync("/bin/cp", ["-cR", installed, copy]);
  const child = spawn(
    join(copy, "Contents/MacOS/Cursor"),
    [
      "--user-data-dir=" + join(root, "profile"),
      "--new-window",
      "--disable-extensions",
      "--force-renderer-accessibility",
      "--disable-backgrounding-occluded-windows",
      "--disable-renderer-backgrounding",
      "--disable-background-timer-throttling",
    ],
    {
      stdio: "ignore",
      env: Object.fromEntries(
        Object.entries(process.env).filter(([k]) =>
          /^(?:HOME|USER|LOGNAME|SHELL|PATH|TMPDIR|LANG|LC_.*|__CF_USER_TEXT_ENCODING)$/.test(k),
        ),
      ),
    },
  );
  const stop = () => child.kill("SIGTERM");
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
  await once(child, "spawn");
  console.log(
    "Wait for the welcome screen. Run this instead of block 1, then continue at block 2.",
  );
  console.log("var relayApp = await cua.getApp(" + JSON.stringify(copy) + ");");
  await once(child, "exit");
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 3 });
}
