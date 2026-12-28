import { parseArgs } from "node:util";
import { resolve } from "node:path";
import { enroll, runAgent } from "../src/host-agent.js";
const help = `pnpm e2e:host:agent enroll --url HTTPS_ORIGIN --worker ID --out NEW_FILE < PRIVATE_CODE
pnpm e2e:host:agent start --config APPROVED_PROFILES.json`;
async function main() {
  const [cmd, ...args] = process.argv.slice(2);
  if (!cmd || cmd === "--help") return console.log(help);
  const { values } = parseArgs({
    args,
    options: {
      url: { type: "string" },
      worker: { type: "string" },
      out: { type: "string" },
      config: { type: "string" },
    },
  });
  if (
    cmd === "enroll" &&
    values.worker &&
    values.url &&
    values.out &&
    !values.config &&
    !process.stdin.isTTY
  ) {
    let code = "";
    for await (const chunk of process.stdin) {
      code += chunk;
      if (code.length > 128) throw Error();
    }
    await enroll(values.url, values.worker, code.trim(), resolve(values.out));
    console.log("Worker paired. Keep the saved credential private and start the agent.");
  } else if (cmd === "start" && values.config && Object.keys(values).length === 1) {
    const abort = new AbortController();
    process.once("SIGINT", () => abort.abort());
    process.once("SIGTERM", () => abort.abort());
    await runAgent(resolve(values.config), abort.signal);
  } else throw Error();
}
main().catch(() => {
  console.error(
    "Check the private profile file, coordinator and invitation. After an interrupted pairing, check the saved credential before issuing a fresh invitation.\n" +
      help,
  );
  process.exitCode = 2;
});
