import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { writeFile } from "node:fs/promises";
import { monitorPage } from "../src/fleet-monitor-view.js";
import { monitorSnapshot } from "../src/fleet-monitor.js";
import { startMonitor } from "../src/fleet-monitor-server.js";
import { readSuite } from "../src/suite.js";

const help = `pnpm e2e:monitor [[--pool DIR] [--suite FILE] | --run DIR [--previous DIR]] [--export NEW.html]
With no input, open the capacity planner without a project or workers.
Use --pool to follow UTC cycles or --run to inspect one plan.
Use --suite to load planning settings. With --pool it requires the current UTC window.
Open the printed local URL. Ctrl+C stops monitoring. --export writes a standalone
snapshot instead of starting the read-only local monitor.`;

async function start() {
  const { values: args } = parseArgs({
    options: {
      help: { type: "boolean" },
      pool: { type: "string" },
      suite: { type: "string" },
      run: { type: "string" },
      previous: { type: "string" },
      export: { type: "string" },
    },
  });
  if (args.help) return console.log(help);
  if (
    (args.run && args.pool) ||
    (args.suite && args.run) ||
    (args.previous && !args.run) ||
    Object.values(args).some((value) => typeof value === "string" && !value.trim())
  )
    throw Error(help);
  const preset = args.suite ? await readSuite(resolve(args.suite)) : undefined;
  const source = args.pool
    ? { pool: resolve(args.pool), ...(args.suite ? { suite: resolve(args.suite) } : {}) }
    : args.run
      ? { run: resolve(args.run), previous: args.previous ? resolve(args.previous) : undefined }
      : undefined;
  if (args.export) {
    const output = resolve(args.export);
    const data = source ? await monitorSnapshot(source) : null;
    if (source && !data) throw Error("No scheduled run in this pool yet.");
    await writeFile(output, monitorPage(data, false, preset), { flag: "wx", mode: 0o600 });
    return console.log(output);
  }
  const { url } = await startMonitor(source, preset);
  console.log("Relay desktop monitor · " + url);
}
start().catch((error) => {
  console.error(error instanceof Error ? error.message : "Cannot start monitor");
  process.exitCode = 3;
});
