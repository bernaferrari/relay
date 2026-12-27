// One invocation per host per wall-clock slot from launchd or a private CI
// scheduler. No daemon, shell transport, provider account or writable API.
import { parseArgs } from "node:util";
import { join, resolve } from "node:path";
import { stat, writeFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { claim, createFleet, workFleet } from "../src/fleet.js";
import { readDispatch } from "../src/fleet-dispatch.js";
import { scheduledMismatch } from "../src/scheduled-plan.js";
import { atomicJson } from "../src/import-run.js";
import { readPlan, reportFleet, part } from "../src/fleet-report.js";
import { writeFleetJUnit } from "../src/fleet-junit.js";
import {
  defaults,
  utcStart,
  validTick,
  validatePool,
  validateSuite,
  windowName,
} from "../src/suite.js";
import { reserveWindow } from "../src/suite-window.js";

const usage = `pnpm e2e:cycle --pool DIR --project DIR --artifact APP --trust-project
    [--machines 1] [--slot 1] [--elect] [--target macOS] [--period 180] [--offset 0] [--batch 20]
    [--minimum-tests 1] [--selection-digest SHA256] [--estimate-seconds 60]

Invoke once per machine at the beginning of each period in UTC. Slot 1 plans
the suite and publishes the final report. Use --elect on every Mac to let the
first available slot coordinate. Use a private pool per suite.
Period and UTC offset from midnight are in minutes. Use the same parameters on each host except for slot
and local checkout paths. The planner and workers run trusted project code.`;
async function exists(path: string) {
  return stat(path).then(
    () => true,
    (error) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
}
async function cycle() {
  const { values: args, tokens } = parseArgs({
    tokens: true,
    options: {
      help: { type: "boolean" },
      pool: { type: "string" },
      project: { type: "string" },
      artifact: { type: "string" },
      machines: { type: "string" },
      slot: { type: "string" },
      elect: { type: "boolean" },
      target: { type: "string" },
      period: { type: "string" },
      offset: { type: "string" },
      batch: { type: "string" },
      "minimum-tests": { type: "string" },
      "selection-digest": { type: "string" },
      "tick-start": { type: "string" },
      "estimate-seconds": { type: "string" },
      "trust-project": { type: "boolean" },
    },
  });
  if (args.help) {
    console.log(usage);
    return;
  }
  if (
    !args.pool?.trim() ||
    !args.project?.trim() ||
    !args.artifact?.trim() ||
    !args["trust-project"]
  )
    throw Error(usage);
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || seen.has(token.name))
      throw Error("Supply each cycle setting only once.");
    if (
      token.value !== undefined &&
      !["pool", "project", "artifact", "target", "selection-digest"].includes(token.name) &&
      !/^\d+$/.test(token.value)
    )
      throw Error("Use a whole number for --" + token.name);
    seen.add(token.name);
  }
  const suite = validateSuite({
    version: defaults.version,
    target: args.target ?? defaults.target,
    periodMinutes: Number(args.period ?? defaults.periodMinutes),
    offsetMinutes: Number(args.offset ?? defaults.offsetMinutes),
    batch: Number(args.batch ?? defaults.batch),
    estimateSeconds: Number(args["estimate-seconds"] ?? defaults.estimateSeconds),
    minimumTests: Number(args["minimum-tests"] ?? defaults.minimumTests),
    ...(args["selection-digest"] !== undefined && { selectionDigest: args["selection-digest"] }),
  });
  const machines = Number(args.machines ?? 1),
    slot = Number(args.slot ?? (machines === 1 ? 1 : 0));
  if (
    ![machines, slot].every(Number.isSafeInteger) ||
    machines < 1 ||
    machines > 128 ||
    slot < 1 ||
    slot > machines
  )
    throw Error("Choose a unique slot from 1 to the configured machine count.");
  const pool = resolve(args.pool);
  await validatePool(pool, args.project, args.artifact);
  const now = Date.now();
  const duration = suite.periodMinutes * 60000;
  const start = utcStart(suite, now);
  const deadline = start + duration;
  const staleTick = () =>
    args["tick-start"] !== undefined &&
    (Number(args["tick-start"]) !== start || !validTick(start, Date.now()));
  if (staleTick()) throw Error("Scheduled tick expired before the cycle could start.");
  // A Mac waking late must not start last night's suite or overlap the next one.
  if (deadline - now < 60000) throw Error("Less than a minute remains. Wait for the next period.");
  const pathFor = (at: number) => join(pool, windowName(at));
  const run = pathFor(start);
  const common = {
    run,
    project: resolve(args.project),
    artifact: resolve(args.artifact),
    target: suite.target,
    trust: "trusted-project" as const,
  };
  process.env.RELAY_FLEET_ARTIFACT = common.artifact;
  process.env.E2E_TELEMETRY_DISABLED = "1";
  process.env.CI = "1";
  const stop = new AbortController();
  const { signal } = stop;
  process.once("SIGINT", () => stop.abort());
  process.once("SIGTERM", () => stop.abort());
  const pause = () => delay(2000, undefined, { signal });
  const { batch, minimumTests, estimateSeconds, target } = suite;
  await reserveWindow(pool, {
    start,
    deadline,
    machines,
    target,
    batch,
    minimumTests,
    estimateSeconds,
    selectionDigest: suite.selectionDigest,
    elect: Boolean(args.elect),
  });
  if (staleTick() || Date.now() >= deadline)
    throw Error("Scheduled window expired before election.");
  signal.throwIfAborted();
  // The election is never stolen, even if a planner is slow. A fixed
  // coordinator is useful when only one host is supposed to select the build.
  const election = run + ".election";
  await claim(election);
  if (!(await claim(join(election, "slot-" + slot))))
    throw Error("This slot already joined the current election.");
  const coordinator = (args.elect || slot === 1) && (await claim(join(election, "planner")));
  const dispatch = join(election, "planner", "dispatch.json");
  if (coordinator) {
    let forecast;
    try {
      await writeFile(join(election, "planner", "slot"), String(slot), { flag: "wx", mode: 0o600 });
      if (await exists(run)) throw Error("A cycle already exists for this window.");
      signal.throwIfAborted();
      const previous = pathFor(start - duration);
      forecast = await createFleet({
        ...common,
        machines,
        minutes: suite.periodMinutes,
        deadline,
        batch,
        minimumTests,
        selectionDigest: suite.selectionDigest,
        estimateSeconds,
        ...((await exists(join(previous, "summary.json"))) ? { previous } : {}),
      });
      await atomicJson(dispatch, { digest: forecast.digest }, signal);
    } catch (error) {
      // A validation failure is final. Tell peers immediately so they cannot
      // join an unrelated plan with a coincidentally matching folder name.
      await atomicJson(dispatch, { failed: true }).catch(() => {});
      throw error;
    }
    console.log(JSON.stringify({ run, coordinator: slot, ...forecast }));
  } else {
    while (!(await exists(dispatch))) {
      if (Date.now() >= Math.min(start + duration, now + 600000))
        throw Error("No coordinator plan arrived.");
      await pause();
    }
  }
  const decision = await readDispatch(pool, start);
  if (!decision || "failed" in decision)
    throw Error("The coordinator could not create a plan. Check the planning job.");
  const plan = await readPlan(run);
  if (plan.machines !== machines || scheduledMismatch(plan, suite, start, decision.digest))
    throw Error("Cycle settings disagree with the current plan.");
  const verifyDispatch = async (digest: string) => {
    const current = await readDispatch(pool, start);
    if (
      !current ||
      !("digest" in current) ||
      current.digest !== decision.digest ||
      digest !== decision.digest
    )
      throw Error("Coordinator decision changed during the scheduled run.");
  };
  const done = (index: number) => join(run, "finished-" + index);
  // A racing second invocation must never publish a finished marker on behalf
  // of the first process, even when the slot's worker lock is still occupied.
  if ((await exists(done(slot))) || !(await claim(join(run, "started-" + slot))))
    throw Error("This slot already started the current cycle.");
  let error: unknown;
  try {
    const result = await workFleet({
      ...common,
      slot,
      signal,
      verifyDispatch,
      onProgress: (index, status) => console.error("Shard", index, status),
    });
    console.log(JSON.stringify(result));
    if (result.failed) process.exitCode = 1;
  } catch (cause) {
    error = cause;
  }
  await writeFile(done(slot), JSON.stringify({ ok: !error }), { flag: "wx", mode: 0o600 });
  if (coordinator) {
    // Only this process publishes. A dead worker's claim remains unfinished.
    const allDone = async (paths: string[]) =>
      (await Promise.all(paths.map(exists))).every(Boolean);
    while (!signal.aborted && Date.now() < plan.deadline) {
      await verifyDispatch(decision.digest);
      if (
        (await allDone(plan.shards.map((s) => join(part(run, s.index), "result.json")))) ||
        (await allDone(Array.from({ length: machines }, (_, i) => done(i + 1))))
      )
        break;
      await pause();
    }
    await verifyDispatch(decision.digest);
    const summary = await reportFleet(run, join(run, "index.html"), decision.digest);
    const junit = await writeFleetJUnit(run, join(run, "junit.xml"), decision.digest);
    await verifyDispatch(summary.planDigest);
    if (junit.status !== summary.status)
      throw Error("Evidence changed while publishing the scheduled report.");
    console.log(JSON.stringify(summary));
    process.exitCode = summary.status === "passed" ? 0 : summary.status === "failed" ? 1 : 3;
  }
  if (error) throw error;
}
try {
  await cycle();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Desktop cycle failed");
  process.exitCode = 3;
}
