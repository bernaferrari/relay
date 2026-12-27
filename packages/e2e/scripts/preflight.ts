import { parseArgs } from "node:util";
import { preflight } from "../src/preflight.js";

const usage = `pnpm e2e:preflight --project DIR --artifact Example.app [--run PLANNED_DIR] [--probe-pool EXISTING_DIR] [--json]

Checks a generated Mac project without loading its config or running tests.
Only --probe-pool writes a disposable claim and receipt in the selected pool.`;

try {
  const { values, tokens } = parseArgs({
    tokens: true,
    options: {
      project: { type: "string" },
      artifact: { type: "string" },
      run: { type: "string" },
      "probe-pool": { type: "string" },
      json: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  const seen = new Set<string>();
  for (const token of tokens) {
    if (token.kind !== "option" || seen.has(token.name) || token.value?.trim() === "")
      throw Error();
    seen.add(token.name);
  }
  if (values.help) console.log(usage);
  else {
    if (!values.project || !values.artifact) throw Error();
    const result = await preflight({
      project: values.project,
      artifact: values.artifact,
      run: values.run,
      probePool: values["probe-pool"],
    });
    if (values.json) console.log(JSON.stringify(result));
    else {
      console.log(result.status === "ready" ? "Worker checks passed" : "Worker needs attention");
      for (const check of result.checks) console.log((check.passed ? "✓ " : "✗ ") + check.message);
      if (result.projectDigest) console.log("Project  " + result.projectDigest);
      if (result.artifactDigest) console.log("Build    " + result.artifactDigest);
      console.log("No project code executed. Inventory and actual app behavior remain unverified.");
    }
    if (result.status === "blocked") process.exitCode = 1;
  }
} catch {
  console.error(usage);
  process.exitCode = 3;
}
