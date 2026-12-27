import { spawn } from "node:child_process";
import { once } from "node:events";
import { realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  agent,
  cycleArgs,
  defaults,
  due,
  preview,
  readSuite,
  suiteFingerprint,
  utcStart,
  validatePool,
  type Worker,
} from "../src/suite.js";

const help = `pnpm e2e:suite init --out NEW.json
pnpm e2e:suite preview [--suite FILE] [--tests 800] [--machines 1]
pnpm e2e:suite run --suite FILE --pool DIR --project DIR --artifact APP --trust-project [--machines N --slot N]
pnpm e2e:suite launchd --suite FILE --pool DIR --project DIR --artifact APP --trust-project [--machines N --slot N] --out NEW.plist

Preview estimates the workload without collecting tests. Run starts one UTC
cycle on this worker. Launchd writes a review file only. See packages/e2e/SUITE.md.`;

const root = resolve(import.meta.dirname, "..");
async function start() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || args.includes("--help")) return console.log(help);
  const common = ["suite", "pool", "project", "artifact", "machines", "slot"];
  const keys =
    command === "init"
      ? ["out"]
      : command === "preview"
        ? ["suite", "tests", "machines"]
        : command === "run"
          ? common
          : command === "launchd"
            ? [...common, "out"]
            : command === "tick"
              ? [...common, "fingerprint"]
              : null;
  if (!keys) throw Error(help);
  const { values, tokens } = parseArgs({
    args,
    tokens: true,
    options: {
      ...Object.fromEntries(keys.map((key) => [key, { type: "string" }])),
      ...(keys.includes("pool") ? { "trust-project": { type: "boolean" } } : {}),
    },
  });
  const names = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || names.has(token.name)) throw Error(help);
    names.add(token.name);
  }
  const flags: Record<string, unknown> = values;
  const value = (name: string) => {
    const v = flags[name];
    if (typeof v !== "string" || !v.trim()) throw Error("Supply --" + name + ".");
    return v;
  };
  const integer = (name: string, min: number, max: number, fallback?: number) => {
    if (!names.has(name) && fallback !== undefined) return fallback;
    const v = value(name);
    if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max)
      throw Error(`Choose --${name} from ${min} to ${max}.`);
    return Number(v);
  };
  const save = async (data: string) => {
    const out = resolve(value("out"));
    // Keep generation separate from deployment even through a symlinked parent.
    const directory = await realpath(dirname(out));
    if (/\/(LaunchAgents|LaunchDaemons)(\/|$)/i.test(directory))
      throw Error("Choose a review folder outside LaunchAgents and LaunchDaemons.");
    await writeFile(out, data, { mode: 0o600, flag: "wx" });
    return out;
  };
  if (command === "init") {
    console.log(await save(JSON.stringify(defaults, null, 2) + "\n"));
    return;
  }
  const machines = integer("machines", command === "preview" ? 0 : 1, 128, 1);
  if (command === "preview") {
    const suite = names.has("suite") ? await readSuite(value("suite")) : defaults;
    console.log(JSON.stringify(preview(suite, integer("tests", 1, 10000, 800), machines), null, 2));
    return;
  }
  if (flags["trust-project"] !== true)
    throw Error("Review the executable project, then pass --trust-project.");
  const host: Worker = {
    suite: resolve(value("suite")),
    pool: resolve(value("pool")),
    project: resolve(value("project")),
    artifact: resolve(value("artifact")),
    machines,
    slot: integer("slot", 1, machines, machines === 1 ? 1 : undefined),
  };
  const suite = await readSuite(host.suite);
  if (command === "launchd") {
    await validatePool(host.pool, host.project, host.artifact);
    const { label, plist } = agent(suite, host, root, process.env.RELAY_FLEET_MIN_FREE_MIB);
    console.log(JSON.stringify({ label, out: await save(plist), installed: false }));
    return;
  }
  const cycleOptions = cycleArgs(suite, host);
  if (command === "tick") {
    if (value("fingerprint") !== suiteFingerprint(suite, host))
      throw Error("Suite settings changed. Review and regenerate this agent.");
    const now = Date.now();
    if (!(await due(suite, host, now))) return;
    cycleOptions.push("--tick-start", String(utcStart(suite, now)));
  }
  const child = spawn(
    process.execPath,
    ["--import", "tsx", join(root, "scripts", "cycle.ts"), ...cycleOptions],
    { cwd: root, stdio: "inherit" },
  );
  const interrupt = () => child.kill("SIGINT");
  const terminate = () => child.kill("SIGTERM");
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    const [exitCode] = await once(child, "close");
    process.exitCode = exitCode ?? 3;
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", terminate);
  }
}

start().catch((error) => {
  const code = (error as NodeJS.ErrnoException)?.code;
  console.error(
    code === "EEXIST"
      ? "Choose a new output file."
      : code
        ? help
        : error instanceof Error
          ? error.message
          : help,
  );
  process.exitCode = 3;
});
