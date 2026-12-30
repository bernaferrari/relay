import { realpath } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { gitChanges, planChanges } from "../src/change-plan.ts";
import { discoverE2EProject } from "../src/project.ts";

const usage = "pnpm e2e:change-plan --project PATH --since HEAD --trust-project";
async function main() {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      project: { type: "string" },
      since: { type: "string" },
      "trust-project": { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) return console.log(usage);
  if (!values.project || !values.since || !values["trust-project"] || tokens.length !== 3)
    throw Error("Review the executable project before planning. " + usage);
  const project = await realpath(values.project);
  const config = join(project, "e2e.config.ts");
  const signal = AbortSignal.timeout(60000);
  const inventory = await discoverE2EProject(project, config, signal);
  const tests = inventory.filter((t) => t.disposition === "run");
  const changes = await gitChanges(project, values.since, signal);
  const plan = await planChanges(tests, project, config, changes, signal);
  console.log(JSON.stringify(plan, null, 2));
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Could not read the test inventory.");
  process.exitCode = 2;
});
