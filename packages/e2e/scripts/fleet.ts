import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { createFleet, workFleet } from "../src/fleet.js";
import { reportFleet } from "../src/fleet-report.js";
import { compareSelection, verifiedSelection } from "../src/fleet-selection.js";
import { collectFleet } from "../src/fleet-collect.js";
import { writeFleetJUnit } from "../src/fleet-junit.js";
import { readSuite } from "../src/suite.js";

const help = `Relay self-hosted E2E

  fleet plan --run NEW_DIR --project DIR (--target NAME | --suite FILE) --artifact PATH --trust-project
             [--machines 1] [--minutes 180] [--batch 25] [--estimate-seconds 60] [--minimum-tests 1]
             [--selection-digest HEX] [--previous DIR] [--portable]
  fleet selection --run DIR [--out NEW.json | --compare BASELINE.json]
  fleet work --run DIR --project DIR --target NAME --artifact PATH --trust-project [--slot 1]
             [--plan ORIGINAL_DIR --digest PLAN_DIGEST]
  fleet collect --plan ORIGINAL_DIR --run NEW_DIR [--from WORKER_DIR ...] [--html NEW.html] [--junit NEW.xml]
  fleet report --run DIR [--html NEW.html] [--junit NEW.xml]

Run one work process per Mac with a unique slot from 1 to --machines.
Set RELAY_FLEET_MIN_FREE_MIB per worker to guard the evidence and receipt volumes.
Use an absolute local build path or a shared artifact mirrored onto each Mac.
Plan and work execute project code. Review the checkout before granting trust.
Selection compares planned identities. Use report or collect for test outcomes.
See packages/e2e/FLEET.md and packages/e2e/SELECTION.md.`;

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (!command || command === "--help" || args.includes("--help")) {
    console.log(help);
    return;
  }
  if (!["plan", "work", "report", "collect", "selection"].includes(command)) throw new Error(help);
  const reporting = command === "report" || command === "collect";
  const keys = ["run"];
  if (reporting) keys.push("html", "junit");
  else if (command === "selection") keys.push("out", "compare");
  else keys.push("project", "artifact", "target");
  if (command === "collect") keys.push("plan");
  if (command === "plan")
    keys.push(
      "machines",
      "minutes",
      "batch",
      "estimate-seconds",
      "minimum-tests",
      "selection-digest",
      "previous",
      "suite",
    );
  if (command === "work") keys.push("slot", "plan", "digest");
  const { values, tokens } = parseArgs({
    args,
    strict: true,
    tokens: true,
    options: {
      ...Object.fromEntries(keys.map((key) => [key, { type: "string" }])),
      ...(reporting || command === "selection" ? {} : { "trust-project": { type: "boolean" } }),
      ...(command === "plan" ? { portable: { type: "boolean" } } : {}),
      ...(command === "collect" ? { from: { type: "string", multiple: true } } : {}),
    },
  });
  const seen = new Set<string>();
  for (const token of tokens)
    if (token.kind === "option" && token.name !== "from") {
      if (seen.has(token.name)) throw new Error("Duplicate --" + token.name);
      seen.add(token.name);
    }
  const flags: Record<string, unknown> = values;
  const required = (name: string) => {
    const value = flags[name];
    if (typeof value !== "string" || !value.trim()) throw new Error("Supply --" + name);
    return value;
  };
  const run = resolve(required("run"));
  if (command === "selection") {
    if (flags.compare !== undefined) {
      if (flags.out !== undefined) throw Error("Choose either --compare or --out.");
      const diff = await compareSelection(run, resolve(required("compare")));
      console.log(JSON.stringify(diff));
      if (diff.status === "changed") process.exitCode = 1;
    } else {
      const out = flags.out === undefined ? undefined : resolve(required("out"));
      console.log(JSON.stringify(await verifiedSelection(run, out)));
    }
    return;
  }
  if (reporting) {
    if (command === "collect") {
      const dirs = flags.from ?? [];
      if (!Array.isArray(dirs) || dirs.some((path) => typeof path !== "string" || !path.trim()))
        throw Error("Supply each --from directory");
      await collectFleet({
        plan: resolve(required("plan")),
        run,
        from: dirs.map((path) => resolve(path)),
      });
    }
    const summary = await reportFleet(
      run,
      flags.html === undefined ? undefined : resolve(required("html")),
    );
    const junit =
      flags.junit === undefined
        ? undefined
        : await writeFleetJUnit(run, resolve(required("junit")), summary.planDigest);
    if (junit && junit.status !== summary.status)
      throw Error("Fleet evidence changed during export. Inspect the run again.");
    console.log(JSON.stringify({ ...summary, junit }));
    process.exitCode = summary.status === "passed" ? 0 : summary.status === "failed" ? 1 : 3;
    return;
  }
  if (flags["trust-project"] !== true)
    throw new Error("Review the project, then include --trust-project");
  const artifact = resolve(required("artifact"));
  const suite = flags.suite === undefined ? undefined : await readSuite(resolve(required("suite")));
  if (
    suite &&
    ["target", "batch", "minutes", "estimate-seconds", "minimum-tests", "selection-digest"].some(
      (key) => flags[key] !== undefined,
    )
  )
    throw Error("Choose either the suite file or explicit workload settings.");
  const common = {
    run,
    artifact,
    project: resolve(required("project")),
    target: suite?.target ?? required("target"),
    trust: "trusted-project" as const,
  };
  process.env.RELAY_FLEET_ARTIFACT = artifact;
  process.env.E2E_TELEMETRY_DISABLED = "1";
  process.env.CI = "1";
  if (command === "plan") {
    const summary = await createFleet({
      ...common,
      portable: flags.portable === true,
      machines: Number(flags.machines ?? 1),
      minimumTests: Number(suite?.minimumTests ?? flags["minimum-tests"] ?? 1),
      selectionDigest:
        suite?.selectionDigest ??
        (flags["selection-digest"] === undefined ? undefined : required("selection-digest")),
      minutes: Number(suite?.periodMinutes ?? flags.minutes ?? 180),
      batch: Number(suite?.batch ?? flags.batch ?? 25),
      estimateSeconds: Number(suite?.estimateSeconds ?? flags["estimate-seconds"] ?? 60),
      previous: flags.previous === undefined ? undefined : resolve(required("previous")),
    });
    console.log(JSON.stringify(summary));
    if (!summary.fits)
      console.error("Estimate exceeds this window. Add capacity or reduce the selection.");
    return;
  }
  const stop = new AbortController();
  const abort = () => stop.abort();
  process.once("SIGINT", abort);
  process.once("SIGTERM", abort);
  const result = await workFleet({
    ...common,
    delivery:
      flags.plan === undefined && flags.digest === undefined
        ? undefined
        : { plan: resolve(required("plan")), digest: required("digest") },
    slot: Number(flags.plan === undefined ? (flags.slot ?? 1) : required("slot")),
    signal: stop.signal,
    onProgress: (index, state) => console.error("Shard " + index + " " + state),
  });
  console.log(JSON.stringify(result));
  if (result.failed) process.exitCode = 1;
}
try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Fleet error");
  process.exitCode = 3;
}
