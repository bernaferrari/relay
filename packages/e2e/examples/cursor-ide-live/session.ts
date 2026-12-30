import { projectName } from "../cursor-ide/telemetry.ts";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

type Phase = "create" | "send" | "reopen";

// The runner clears its output directory between runs. Keep per-run receipts
// outside it, including when a click is delivered but the next check times out.
export function session(phase: Phase, env = process.env, root = process.cwd()) {
  const id = env.RELAY_IDE_RUN ?? "";
  if (env.RELAY_IDE_PHASE !== phase || !/^[A-F0-9]{8}$/.test(id)) {
    throw new Error(
      "Select a single IDE phase and an eight-digit uppercase hex run ID. See cursor-ide/README.md.",
    );
  }
  const dir = join(root, ".relay", "ide", id);
  const file = (name: Phase | "created") => join(dir, name);
  function requireReceipt(name: "create" | "created" | "send") {
    if (!existsSync(file(name)) || readFileSync(file(name), "utf8") !== id) {
      throw new Error("Missing or invalid IDE receipt for " + name);
    }
  }
  if (phase !== "create") requireReceipt("created");
  if (phase === "reopen") requireReceipt("send");
  else if (existsSync(file(phase))) {
    throw new Error("This operation was already attempted. Inspect the project before proceeding.");
  }
  function claim(action: "create" | "send") {
    if (phase !== action) throw new Error("Wrong live phase");
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    // An exclusive write immediately before the tap also protects racing workers.
    writeFileSync(file(action), id, { flag: "wx", mode: 0o600 });
  }
  function created() {
    if (phase !== "create") throw new Error("Wrong live phase");
    requireReceipt("create");
    writeFileSync(file("created"), id, { flag: "wx", mode: 0o600 });
  }
  return { id, project: projectName(id), claim, created };
}
