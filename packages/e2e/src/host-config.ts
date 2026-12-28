import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { privateConfig } from "@relay/qa-lab";
import { ensureHost, hostName, type Enrollment } from "./host-model.js";
import type { HostStorageConfig } from "./host-storage.js";

import { validateCredentials, validToken } from "./host-bridge.js";
export { validateCredentials, readCredentials, type HostCredentials } from "./host-bridge.js";
export type HostConfig = {
  port: number;
  storage: HostStorageConfig;
  operator: string;
  viewer: string;
  workers: (Enrollment & { token: string })[];
};
const token = () => randomBytes(32).toString("base64url");
const target = (v: unknown) =>
  typeof v === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(v);
function names(data: unknown, check: (v: unknown) => boolean) {
  return (
    Array.isArray(data) &&
    data.length <= 64 &&
    data.every(check) &&
    new Set(data).size === data.length
  );
}
export function validateHost(config: HostConfig) {
  ensureHost(
    config &&
      Number.isInteger(config.port) &&
      config.port >= 0 &&
      config.port <= 65535 &&
      Array.isArray(config.workers) &&
      config.workers.length > 0 &&
      config.workers.length <= 128 &&
      config.workers.every(
        (w) =>
          w &&
          hostName(w.id) &&
          names(w.targets, target) &&
          w.targets.length > 0 &&
          (!("resources" in w) || names(w.resources, hostName)),
      ) &&
      new Set(config.workers.map((w) => w.id)).size === config.workers.length,
    "Use unique worker IDs and public target and resource names.",
  );
  const tokens = [config.operator, config.viewer, ...config.workers.map((w) => w.token)];
  ensureHost(
    tokens.every(validToken) && new Set(tokens).size === tokens.length,
    "Provide separate random credentials for every role.",
  );
  ensureHost(
    config.storage &&
      typeof config.storage === "object" &&
      Object.keys(config.storage).length === 1 &&
      (("sqlite" in config.storage &&
        typeof config.storage.sqlite === "string" &&
        config.storage.sqlite.startsWith("/")) ||
        ("postgres" in config.storage && typeof config.storage.postgres === "string")),
    "Configure an absolute local SQLite path or a PostgreSQL connection.",
  );
  return config;
}
export async function readHostConfig(file: string) {
  return validateHost((await privateConfig(file)) as HostConfig);
}

export async function initHost(options: {
  dir: string;
  port: number;
  url?: string;
  workers: number;
  targets: string[];
  database?: string;
}) {
  const dir = resolve(options.dir);
  const { port, targets } = options;
  ensureHost(
    port > 0 && Number.isInteger(options.workers) && options.workers >= 1 && options.workers <= 128,
    "Choose 1–128 workers and a nonzero port.",
  );
  const operator = token(),
    viewer = token();
  const { url } = validateCredentials({
    url: options.url ?? "http://127.0.0.1:" + port,
    token: operator,
  });
  const workers = Array.from({ length: options.workers }, (_, index) => ({
    id: "mac-" + (index + 1),
    token: token(),
    targets,
  }));
  const storage = options.database
    ? ((await privateConfig(options.database)) as HostStorageConfig)
    : { sqlite: join(dir, "coordinator.sqlite") };
  const settings = validateHost({ port, storage, operator, viewer, workers });
  await mkdir(dir, { mode: 0o700 });
  const save = (name: string, value: object) =>
    writeFile(join(dir, name + ".json"), JSON.stringify(value, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  for (const worker of workers) await save(worker.id, { url, token: worker.token });
  await save("viewer", { url, token: viewer });
  await save("operator", { url, token: operator });
  await save("server", settings);
  return {
    url,
    workers: workers.length,
    targets,
    driver: "sqlite" in storage ? "sqlite" : "postgres",
  };
}
