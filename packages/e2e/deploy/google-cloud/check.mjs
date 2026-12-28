// No network or database access. Never include credential values or parser errors in output.
import { dirname, join } from "node:path";

const usage = "Use proxy, server SERVER_FILE or bundle SERVER_FILE HTTPS_ORIGIN.";
async function check([command, file, origin, ...extra]) {
  if (Number(process.versions.node.split(".")[0]) < 24) return "Use Node 24 or newer.";
  if (extra.length) return usage;
  if (command === "proxy" && file === undefined) {
    // A single standard project:region:instance, without proxy flags or per-instance overrides.
    if (
      !/^[a-z][a-z0-9-]{4,28}[a-z0-9]:[a-z]+-[a-z]+\d+:[a-z](?:[a-z0-9-]{0,96}[a-z0-9])?$/.test(
        process.env.CLOUD_SQL_INSTANCE ?? "",
      )
    )
      return "Set CLOUD_SQL_INSTANCE to one project:region:instance name.";
    return;
  }
  if (
    !file ||
    !((command === "server" && origin === undefined) || (command === "bundle" && origin))
  )
    return usage;
  const { readHostConfig, readCredentials } = await import("../../src/host-config.ts");
  const { port, storage, viewer, operator, workers } = await readHostConfig(file);
  const url = URL.parse(storage.postgres);
  if (
    port !== 8790 ||
    !url ||
    url.protocol !== "postgresql:" ||
    url.username !== "relay_host" ||
    url.host !== "127.0.0.1:5433" ||
    url.pathname !== "/relay" ||
    url.search !== "?sslmode=disable" ||
    url.hash ||
    !url.password ||
    decodeURIComponent(url.password) === "REPLACE_ME" ||
    Array.from(decodeURIComponent(url.password)).some((character) => character.charCodeAt(0) < 32)
  )
    return "Expected port 8790 and the dedicated PostgreSQL login through the local proxy on port 5433.";
  if (command === "server") return;

  const endpoint = URL.parse(origin);
  if (!endpoint || endpoint.origin !== origin || endpoint.protocol !== "https:" || endpoint.port)
    return "Use the private HTTPS origin on port 443 without a trailing slash.";
  for (const { id, token } of [
    { id: "viewer", token: viewer },
    { id: "operator", token: operator },
    ...workers,
  ]) {
    const client = await readCredentials(join(dirname(file), id + ".json"));
    if (client.url !== origin || client.token !== token)
      return "A client file has the wrong endpoint or role credential.";
  }
}

try {
  const error = await check(process.argv.slice(2));
  if (error) {
    console.error(error);
    process.exitCode = 1;
  } else {
    console.log("Relay deployment configuration checked offline.");
  }
} catch {
  console.error(
    "Check the deployment dependencies, file ownership, private permissions and configuration.",
  );
  process.exitCode = 1;
}
