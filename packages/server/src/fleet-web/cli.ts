import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { readCredentials } from "@relay/e2e/host-bridge";
import { privateServerConfig } from "../private-server-config.js";
import { startFleetWeb, type FleetWebConfig } from "./gateway.js";

const usage =
  "Use --viewer FILE or --operator FILE [--media-root DIR] for loopback, or --config FILE for hosted SSO. Optional --host 127.0.0.1|0.0.0.0 --port 8791 --assets DIR.";
async function main() {
  const { values: v } = parseArgs({
    options: {
      config: { type: "string" },
      operator: { type: "string" },
      viewer: { type: "string" },
      port: { type: "string" },
      host: { type: "string" },
      assets: { type: "string" },
      "media-root": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (v.help) {
    console.log(usage);
    return;
  }
  if (
    [v.viewer, v.operator, v.config].filter(Boolean).length !== 1 ||
    (v["media-root"] !== undefined && (!v.operator || !v["media-root"])) ||
    (v.host !== undefined && v.host !== "127.0.0.1" && v.host !== "0.0.0.0") ||
    (v.port !== undefined && !/^\d{1,5}$/.test(v.port))
  )
    throw Error();
  const config: FleetWebConfig = v.config
    ? ((await privateServerConfig(resolve(v.config))) as FleetWebConfig)
    : {
        workspace: "Local workspace",
        access: v.operator ? "operator" : "viewer",
        credential: resolve((v.operator || v.viewer)!),
        ...(v["media-root"] ? { mediaRoot: resolve(v["media-root"]) } : {}),
      };
  const credentials = new Set<string>();
  const workspaces = "workspaces" in config ? config.workspaces : [config];
  if (!Array.isArray(workspaces) || workspaces.length > 32) throw Error();
  for (const workspace of workspaces) {
    if (v.config && !workspace.origin) throw Error();
    const { token } = await readCredentials(workspace.credential);
    if (credentials.has(token)) throw Error("Use separate workspace credentials.");
    credentials.add(token);
  }
  // Portable releases keep the application beside the server, independent
  // of the working directory from which the service was launched.
  const bundled = new URL("./dist-fleet/", import.meta.url);
  const assets = existsSync(bundled)
    ? bundled
    : new URL("../../../app/out/fleet/", import.meta.url);
  const opened = await startFleetWeb({
    config,
    host: v.host,
    port: v.port ? Number(v.port) : 8791,
    assets: v.assets ? resolve(v.assets) : fileURLToPath(assets),
  });
  for (const origin of opened.origins) console.log("Relay Fleet · " + origin);
  let stopping = false;
  const quit = () => {
    if (!stopping) {
      stopping = true;
      void opened.close();
    }
  };
  process.once("SIGINT", quit);
  process.once("SIGTERM", quit);
}
main().catch((e) => {
  const code = (e as NodeJS.ErrnoException)?.code;
  console.error(
    code === "EADDRINUSE"
      ? "Port is in use. Choose a different --port."
      : code === "ENOENT"
        ? "Missing credential, configuration or Fleet build. Run pnpm fleet:web:build and check the supplied paths."
        : "Could not start Fleet. Check private file permissions, sign-in settings and origin. " +
          usage,
  );
  process.exitCode = 1;
});
