import { spawn } from "node:child_process";
import { once } from "node:events";
import { source, withDesktopHelper } from "./build.js";
import { desktopCommand } from "../../desktop/helper-lease.js";

// Empty stdin exits before Session.init. Do not attach, open, or control apps.
export async function startup(lease?: string) {
  const begin = performance.now();
  const { program, args } = desktopCommand(source, lease);
  const proc = spawn(program, args, {
    stdio: ["ignore", "pipe", "ignore"],
    env: {
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR,
    },
    timeout: 60_000,
  });
  let output = "";
  proc.stdout.on("data", (chunk) => {
    output += chunk;
  });
  const [code] = await once(proc, "close");
  if (code !== 1 || JSON.parse(output).error !== "Could not launch the test application.")
    throw Error("Unexpected helper response.");
  return Math.round(performance.now() - begin);
}

if (import.meta.main) {
  const stop = new AbortController();
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  await withDesktopHelper(true, stop.signal, async ({ lease, setupMs }) => {
    if (!lease) throw Error("This Mac could not build the temporary desktop helper.");
    const compiled: number[] = [],
      interpreted: number[] = [];
    for (let n = 0; n < 3; n++) {
      stop.signal.throwIfAborted();
      compiled.push(await startup(lease));
      stop.signal.throwIfAborted();
      interpreted.push(await startup());
    }
    const median = (values: number[]) => [...values].sort((a, b) => a - b)[1];
    const deltaMs = median(interpreted) - median(compiled);
    console.log(
      JSON.stringify({
        setupMs,
        compiled,
        interpreted,
        deltaMs,
        breakEvenLaunches:
          deltaMs > 0
            ? Math.ceil((setupMs + Math.max(0, compiled[0] - median(compiled))) / deltaMs)
            : null,
      }),
    );
  });
}
