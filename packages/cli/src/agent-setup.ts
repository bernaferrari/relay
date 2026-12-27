import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { UsageError } from "./errors.js";
import type { ServerConnection } from "@relay/protocol";

const hosts = {
  codex: [".codex/config.toml", ".agents/skills"],
  claude: [".mcp.json", ".claude/skills"],
  cursor: [".cursor/mcp.json", ".cursor/skills"],
} as const;
export function agentHost(name: string) {
  if (!Object.hasOwn(hosts, name)) throw new UsageError("Choose --agent codex, claude or cursor.");
  return name as keyof typeof hosts;
}

export const relaySkill = `---
name: relay
description: Use Relay to run saved app tests, verify UI changes and diagnose failures with screenshots.
---

Read relay_get_guide for the task (agents, run, debug or record). Call relay_status.
For a website pass targetKind browser. Verify the intended project and target.
Find an existing test with relay_list_tests before creating one. If no app exists,
use relay_get_guide start. For model-free websites, supply url and one quoted
command per line, such as Click "Save" and Check "Saved" is visible. Use mode: local
in YAML to reject unsupported steps. Freeform steps require a configured model.
Use relay_run_test with testId, appMapId and targetId. For a code change use
relay_check_change scoped to affected testIds or areas. If running, read
relay_get_verdict using the runId. Never repeat uncertain input.
On failure use relay_inspect_failure, inspect evidence and fix the app before
rerunning the same test. Do not weaken checks or approve screenshots.
Report the run ID, outcome, expected and observed behavior, evidence and blockers.
If MCP is unavailable, use relay guide agents and relay run --json.
`;

export async function setupAgent(
  cwd: string,
  host: keyof typeof hosts,
  connection: ServerConnection,
  credentialSource: string | undefined,
  mobile: boolean,
) {
  const server = new URL(connection.url);
  if (
    server.username ||
    server.password ||
    server.search ||
    server.hash ||
    !["https:", "http:"].includes(server.protocol)
  )
    throw new UsageError("Use a Relay HTTP URL without embedded credentials, query or fragment.");
  const [file, skills] = hosts[host];
  const root = resolve(import.meta.dirname, "../../..");
  const connector = join(root, "packages/mcp/dist/relay-mcp.js");
  const source = existsSync(join(root, "packages/mcp/scripts/build.mjs"));
  if (source && !existsSync(connector)) {
    const build = spawnSync(process.execPath, ["scripts/build.mjs"], {
      cwd: join(root, "packages/mcp"),
      encoding: "utf8",
    });
    if (build.status !== 0)
      throw new UsageError(
        "Build the connector in the Relay checkout with pnpm --filter @relay/mcp build.",
      );
  }
  const command = source ? process.execPath : "relay-mcp";
  const args = [
    ...(source ? [connector] : []),
    "--profile",
    mobile ? "device" : "qa",
    "--server",
    connection.url,
    "--organization",
    connection.organizationId,
    "--project",
    connection.projectId,
    "--actor",
    "agent:" + host,
    ...(credentialSource ? ["--credential-source", credentialSource] : []),
  ];
  const config = { command, args };
  const path = join(cwd, file);
  const old = existsSync(path) ? await readFile(path, "utf8") : undefined;
  let content: string;
  if (host === "codex") {
    const block =
      "[mcp_servers.relay]\ncommand = " +
      JSON.stringify(command) +
      "\nargs = " +
      JSON.stringify(args) +
      "\n";
    if (old && !old.endsWith(block) && /mcp_servers[^\n]*relay|^\s*mcp_servers\s*=/mu.test(old))
      throw new UsageError(
        "Existing Relay configuration kept. Review " + file + " before installing.",
      );
    content = old?.endsWith(block) ? old : (old ? old.trimEnd() + "\n\n" : "") + block;
  } else {
    const doc = old === undefined ? {} : JSON.parse(old);
    if (
      !doc ||
      typeof doc !== "object" ||
      Array.isArray(doc) ||
      (doc.mcpServers !== undefined &&
        (!doc.mcpServers || typeof doc.mcpServers !== "object" || Array.isArray(doc.mcpServers)))
    )
      throw new UsageError("Invalid MCP settings in " + file);
    doc.mcpServers ??= {};
    if (
      Object.hasOwn(doc.mcpServers, "relay") &&
      JSON.stringify(doc.mcpServers.relay) !== JSON.stringify(config)
    )
      throw new UsageError(
        "Existing Relay configuration kept. Review " + file + " before installing.",
      );
    doc.mcpServers.relay = config;
    content = JSON.stringify(doc, null, 2) + "\n";
  }
  const skill = skills + "/relay/SKILL.md";
  const skillPath = join(cwd, skill);
  const existingSkill = existsSync(skillPath);
  if (!existingSkill) {
    await mkdir(dirname(skillPath), { recursive: true });
    await writeFile(skillPath, relaySkill, { flag: "wx" });
  }
  if (content !== old) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, { flag: old === undefined ? "wx" : "w" });
  }
  const doctor = spawnSync(
    command,
    [...(source ? [connector] : []), "doctor", ...args.slice(source ? 1 : 0), "--json"],
    { encoding: "utf8", timeout: 20000 },
  );
  const report = doctor.status === 0 ? JSON.parse(doctor.stdout) : undefined;
  const ready = report?.ok === true;
  const modelConfigured =
    typeof report?.modelConfigured === "boolean" ? report.modelConfigured : null;
  const next = ready
    ? "Reload " + host + " and ask your agent to call relay_status to check available targets."
    : doctor.error?.message.includes("ENOENT")
      ? "Install relay-mcp or use the Relay checkout."
      : "Start Relay, check scope and credentials, then rerun init with the same options.";
  return { host, file, skill, existingSkill, connectorReady: ready, modelConfigured, next };
}
