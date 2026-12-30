import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import type { DiscoveredE2ETest } from "./project.js";

export type DeclaredStep = {
  key: string;
  action: string;
  from: string;
  to: string;
  check: string;
};
type Journey = { steps: DeclaredStep[]; bytes: number; background: boolean };
type Paths = { journeys: Map<string, Journey>; captureSteps: boolean; desktopTrace?: true };

const fileLimit = 2 * 1024 * 1024;
const inventoryLimit = 8 * 1024 * 1024;

function requireMap(valid: unknown, message: string): asserts valid {
  if (!valid) throw Error("Invalid relay.map.json. " + message);
}

function record(value: unknown, limit: number): Record<string, unknown> {
  requireMap(value && typeof value === "object" && !Array.isArray(value), "Expected an object.");
  const size = Object.keys(value).length;
  requireMap(size > 0 && size <= limit, "Expected between 1 and " + limit + " entries.");
  return value as Record<string, unknown>;
}

function text(value: unknown, limit = 256) {
  requireMap(
    typeof value === "string" &&
      value.length > 0 &&
      value.length <= limit &&
      value.trim() === value &&
      !/\p{Cc}/u.test(value),
    "Expected nonempty single-line text of at most " + limit + " characters.",
  );
  return value;
}

function keyName(key: string) {
  requireMap(/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,95}$/.test(key), "Invalid route or journey key.");
}

function unique(seen: Set<string>, label: string) {
  const normalized = label.normalize().toLowerCase();
  requireMap(!seen.has(normalized), "Duplicate action or journey title.");
  seen.add(normalized);
}

function parseMap(value: unknown): Paths {
  const map = record(value, 5);
  requireMap(
    Object.keys(map).every((key) =>
      ["routes", "journeys", "captureSteps", "background", "desktopTrace"].includes(key),
    ),
    "Unknown map field.",
  );
  requireMap(
    map.captureSteps === undefined || typeof map.captureSteps === "boolean",
    "captureSteps must be a boolean.",
  );
  const captureSteps = map.captureSteps === true;
  requireMap(
    map.background === undefined || typeof map.background === "boolean",
    "background must be a boolean.",
  );
  requireMap(
    map.desktopTrace === undefined || typeof map.desktopTrace === "boolean",
    "desktopTrace must be a boolean.",
  );
  const defaultBackground = map.background === true;
  const routes = new Map<string, DeclaredStep>();
  const actions = new Set<string>();
  for (const [key, entry] of Object.entries(record(map.routes, 2048))) {
    keyName(key);
    const route = record(entry, 4);
    const action = text(route.action);
    unique(actions, action);
    routes.set(key, {
      key,
      action,
      from: text(route.from),
      to: text(route.to),
      check: text(route.check, 1024),
    });
  }

  const journeys = new Map<string, Journey>();
  const titles = new Set<string>();
  let bytes = 0;
  for (const [key, entry] of Object.entries(record(map.journeys, 10000))) {
    keyName(key);
    const journey = record(entry, 3);
    requireMap(
      Object.keys(journey).every((field) => ["title", "steps", "background"].includes(field)),
      "Unknown journey field.",
    );
    requireMap(
      journey.background === undefined || typeof journey.background === "boolean",
      "Journey background must be a boolean.",
    );
    const background = journey.background ?? defaultBackground;
    const title = text(journey.title, 512);
    unique(titles, title);
    requireMap(
      Array.isArray(journey.steps) && journey.steps.length > 0 && journey.steps.length <= 256,
      "Each journey needs 1 to 256 steps.",
    );
    const steps: DeclaredStep[] = [];
    for (const name of journey.steps) {
      const step = routes.get(text(name, 96));
      requireMap(step, "Journey refers to an unknown route.");
      requireMap(!steps.length || steps.at(-1)?.to === step.from, "Disconnected journey.");
      steps.push(step);
    }
    const cost = Buffer.byteLength(
      JSON.stringify({
        mapSteps: steps,
        ...(captureSteps && { captureSteps }),
        ...(background && { background }),
      }),
    );
    bytes += cost;
    requireMap(bytes <= inventoryLimit, "Expanded journeys exceed the size limit.");
    journeys.set(title, { steps, bytes: cost, background });
  }
  return {
    journeys,
    captureSteps,
    ...(map.desktopTrace === true && { desktopTrace: true as const }),
  };
}

/** This optional data file never imports a module or follows a path from its contents. */
export async function readProjectMap(root: string): Promise<Paths | undefined> {
  const file = await open(
    join(root, "relay.map.json"),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  ).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw Error("Cannot open relay.map.json. Use a readable regular file without symlinks.");
  });
  if (!file) return undefined;
  try {
    const stat = await file.stat();
    requireMap(
      stat.isFile() && stat.size <= fileLimit,
      "Expected a regular file of at most 2 MiB.",
    );
    // Read at most one extra byte even if a writer appends data after stat().
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    requireMap(offset === stat.size, "File changed while reading.");
    let value: unknown;
    try {
      value = JSON.parse(
        new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, offset)),
      );
    } catch {
      throw Error("Invalid relay.map.json. Expected UTF-8 JSON.");
    }
    return parseMap(value);
  } finally {
    await file.close();
  }
}

/** A title may repeat across target/agent pairs of one declaration. If different
 * declarations share it, leave every such case unmapped rather than guessing. */
export function attachProjectMap(pairs: DiscoveredE2ETest[], paths?: Paths) {
  const candidates = new Map<string, { declaration: string; variants: Set<string> }>();
  const ambiguous = new Set<string>();
  for (const pair of pairs) {
    delete pair.mapSteps;
    delete pair.captureSteps;
    delete pair.background;
    delete pair.desktopTrace;
    if (!paths?.journeys.has(pair.title) || (pair.kind && pair.kind !== "test")) continue;
    const declaration = JSON.stringify([pair.file, pair.titlePath]);
    const variant = JSON.stringify([pair.target, pair.agent]);
    const found = candidates.get(pair.title);
    if (!found) candidates.set(pair.title, { declaration, variants: new Set([variant]) });
    else if (found.declaration !== declaration || found.variants.has(variant))
      ambiguous.add(pair.title);
    else found.variants.add(variant);
  }
  if (!paths) return pairs;
  let bytes = 0;
  for (const pair of pairs) {
    const path = paths.journeys.get(pair.title);
    if (!path || ambiguous.has(pair.title) || (pair.kind && pair.kind !== "test")) continue;
    bytes += path.bytes;
    requireMap(bytes <= inventoryLimit, "Expanded test inventory exceeds the size limit.");
    pair.mapSteps = path.steps;
    if (pair.disposition === "run") {
      if (paths.captureSteps) pair.captureSteps = true;
      if (paths.desktopTrace) pair.desktopTrace = true;
      if (path.background) pair.background = true;
    }
  }
  return pairs;
}
