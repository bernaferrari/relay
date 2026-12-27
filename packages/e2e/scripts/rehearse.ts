import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { parseArgs, promisify } from "node:util";
import { readMonitor } from "../src/fleet-monitor.js";
import { monitorPage } from "../src/fleet-monitor-view.js";
import { readPlan, reportFleet } from "../src/fleet-report.js";
import { collectFleet } from "../src/fleet-collect.js";
import { writeFleetJUnit } from "../src/fleet-junit.js";
import { readSuite } from "../src/suite.js";
import { fingerprint, rehearsalTarget } from "../src/fleet-plan.js";

const help = `pnpm e2e:rehearse --out NEW_DIR [--suite FILE] [--tests 800] [--machines 5] [--absent 0] [--fault] [--portable]
Run the installed E2E scheduler against disposable offline cases. No application,
test account, network service or additional Mac is required. --fault deliberately
fails two checks. --absent withholds the last N worker slots.
--portable gives each worker a private plan copy and collects job artifacts.`;

async function rehearse() {
  const { values: o } = parseArgs({
    options: {
      help: { type: "boolean" },
      out: { type: "string" },
      suite: { type: "string" },
      tests: { type: "string" },
      machines: { type: "string" },
      absent: { type: "string" },
      fault: { type: "boolean" },
      portable: { type: "boolean" },
    },
  });
  if (o.help) return console.log(help);
  const suite = o.suite === undefined ? undefined : await readSuite(resolve(o.suite));
  const tests = Number(o.tests ?? 800),
    machines = Number(o.machines ?? 5),
    absent = Number(o.absent ?? 0);
  if (
    !o.out?.trim() ||
    ![tests, machines, absent].every(Number.isInteger) ||
    tests < 2 ||
    tests > 10000 ||
    machines < 1 ||
    machines > Math.min(12, tests) ||
    absent < 0 ||
    absent >= machines
  )
    throw Error(help);
  if (suite && tests < suite.minimumTests)
    throw Error("The rehearsal count is below the suite minimum of " + suite.minimumTests + ".");
  const out = resolve(o.out),
    run = join(out, "run");
  const plan = o.portable ? join(out, "plan") : run;
  const job = (slot: number) => join(out, "job-" + slot);
  await mkdir(out, { mode: 0o700 });
  const root = await mkdtemp(join(tmpdir(), "relay-rehearsal-"));
  const dependencies = resolve(import.meta.dirname, "../node_modules");
  // Each slot has its own checkout, dependencies link, build path and home.
  // E2E actually collects and executes these tests. No desktop engine is launched.
  try {
    async function worker(slot: number) {
      const home = join(root, "host-" + slot),
        project = join(home, "suite"),
        artifact = join(home, "Offline.app");
      await mkdir(join(project, "tests"), { recursive: true });
      await mkdir(join(artifact, "Contents"), { recursive: true });
      await symlink(dependencies, join(project, "node_modules"), "dir");
      await writeFile(join(artifact, "Contents/Info.plist"), "offline non-executable fixture");
      await writeFile(
        join(project, "package.json"),
        JSON.stringify({ name: "relay-rehearsal", type: "module" }),
      );
      await writeFile(
        join(project, "e2e.config.ts"),
        `export default {targets:[{name:"${rehearsalTarget}",platform:"macos"}],cache:"off",workers:1,retries:0}`,
      );
      await writeFile(
        join(project, "tests/offline.e2e.ts"),
        `import {test,expect} from "e2e";
import {readFile} from "node:fs/promises";
import {join} from "node:path";
for(let i=1;i<=${tests};i++)test("Offline scheduler check "+i,async()=>{
  const build=await readFile(join(process.env.RELAY_FLEET_ARTIFACT,"Contents/Info.plist"),"utf8");
  expect(build).toBe("offline non-executable fixture");
  expect(process.env.RELAY_REHEARSAL_FAULT !== "1" || i>2).toBe(true);
});
`,
      );
      return async (command: string, ...options: string[]) => {
        const delivery: string[] = [];
        if (o.portable && command === "work") {
          const inbox = join(home, "input");
          await mkdir(inbox, { mode: 0o700 });
          const digest = fingerprint(await readPlan(plan));
          await copyFile(join(plan, "plan.json"), join(inbox, "plan.json"));
          delivery.push("--plan", inbox, "--digest", digest);
        }
        const args = [
          "--import",
          "tsx",
          join(import.meta.dirname, "fleet.ts"),
          command,
          "--target",
          rehearsalTarget,
          "--run",
          command === "plan" ? plan : o.portable ? job(slot) : run,
          ...delivery,
          "--artifact",
          artifact,
          "--project",
          project,
          "--trust-project",
          ...options,
        ];
        try {
          await promisify(execFile)(process.execPath, args, {
            env: { ...process.env, HOME: home, RELAY_REHEARSAL_FAULT: o.fault ? "1" : "0" },
            timeout: 300000,
          });
        } catch (e) {
          const error = e as { code?: number; stderr?: string };
          if (error.code === 1 && o.fault && command === "work") return;
          throw Error(error.stderr || "A rehearsal process stopped unexpectedly.");
        }
      };
    }
    const hosts = await Promise.all(
      Array.from({ length: machines - absent }, (_, i) => worker(i + 1)),
    );
    await hosts[0](
      "plan",
      "--machines",
      String(machines),
      "--batch",
      String(suite?.batch ?? 20),
      "--minutes",
      String(suite?.periodMinutes ?? 180),
      "--estimate-seconds",
      String(suite?.estimateSeconds ?? 60),
      "--minimum-tests",
      String(suite?.minimumTests ?? tests),
      ...(o.portable ? ["--portable"] : []),
    );
    console.log(
      o.portable
        ? "Running isolated CI jobs with local copies of the plan."
        : "Offline rehearsal underway. Monitor with pnpm e2e:monitor --run " + JSON.stringify(run),
    );
    const workers = await Promise.allSettled(
      hosts.map((host, i) => host("work", "--slot", String(i + 1))),
    );
    if (o.portable) await collectFleet({ run, plan, from: hosts.map((_, i) => job(i + 1)) });
    const summary = await reportFleet(run, join(out, "results.html"));
    const junit = await writeFleetJUnit(run, join(out, "junit.xml"));
    if (junit.status !== summary.status) throw Error("The XML and fleet results disagree.");
    const data = await readMonitor({ run });
    await writeFile(join(out, "monitor.html"), monitorPage(data, false, suite), {
      flag: "wx",
      mode: 0o600,
    });
    console.log(
      JSON.stringify({
        offline: true,
        ...(suite?.selectionDigest && { selectionVerified: false }),
        transport: o.portable ? "artifacts" : "shared",
        hosts: hosts.length,
        completed: summary.completedCases,
        unclean: summary.uncleanCases,
        status: summary.status,
        output: out,
      }),
    );
    for (const result of workers) if (result.status === "rejected") throw result.reason;
    if (o.portable && absent) {
      if (summary.status !== "incomplete" || summary.completedCases >= tests)
        throw Error("The missing portable assignment was not detected.");
      process.exitCode = 3;
      return;
    }
    if (
      summary.completedCases !== tests ||
      summary.uncleanCases !== (o.fault ? 2 : 0) ||
      summary.status !== (o.fault ? "failed" : "passed")
    )
      throw Error("Rehearsal results differ from the expected outcomes.");
    if (o.fault) process.exitCode = 1;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
rehearse().catch((error) => {
  console.error(error instanceof Error ? error.message : "Rehearsal failed");
  process.exitCode = 3;
});
