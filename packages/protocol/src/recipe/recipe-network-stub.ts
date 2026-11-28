import * as z from "zod/v4";
import { measureBoundedJsonValue } from "../json-value-bounds.js";

/** Network methods Relay will match exactly after upper-case normalization. */
export const RECIPE_NETWORK_STUB_METHODS = [
  "GET",
  "POST",
  "PUT",
  "PATCH",
  "DELETE",
  "HEAD",
  "OPTIONS",
] as const;

export type RecipeNetworkStubMethod = (typeof RECIPE_NETWORK_STUB_METHODS)[number];

export const RECIPE_NETWORK_STUB_LIMITS = Object.freeze({
  maxStubs: 20,
  maxUrlLength: 2048,
  maxDelayMs: 60_000,
  maxJsonSerializedBytes: 64 * 1024,
});

/** A deterministic browser network fixture. `url` is a Playwright glob or
 * exact URL; absence of `method` matches every method; absence of `status`
 * means 200; absence of `json` means an empty response body. Stub bodies are
 * static JSON data: interpolation and secret references are invalid at parse
 * time rather than being resolved at runtime. */
export type RecipeNetworkStub = {
  url: string;
  method?: RecipeNetworkStubMethod;
  status?: number;
  json?: unknown;
  delayMs?: number;
};

const REGEXP_ESCAPED_CHARS = new Set([
  "$",
  "^",
  "+",
  ".",
  "*",
  "(",
  ")",
  "|",
  "\\",
  "?",
  "{",
  "}",
  "[",
  "]",
]);

/** Compile the Playwright-style public glob grammar used by browser route
 * interception. Relay compiles it itself so first-match-wins ordering and
 * method matching are explicit instead of depending on handler registration. */
export function recipeNetworkStubGlobToRegex(pattern: string): RegExp {
  let glob = pattern;
  // Playwright resolves exact absolute URLs through the URL parser before
  // compiling a glob. Do the same for the non-glob case so an exact
  // `https://shop.example` matcher also matches the canonical trailing-slash
  // request URL. Wildcard/group patterns intentionally remain author-facing
  // glob text because URL parsing would treat their `*` tokens literally.
  if (!/[*{}\\]/u.test(glob) && /^[A-Za-z][A-Za-z0-9+.-]*:/u.test(glob)) {
    try {
      glob = new URL(glob).toString();
    } catch {
      // Schema validation reports malformed glob structure separately. Keep
      // the original pattern here so route installation remains deterministic.
    }
  }
  const tokens = ["^"];
  let inGroup = false;
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index]!;
    if (char === "\\" && index + 1 < glob.length) {
      const escaped = glob[++index]!;
      tokens.push(REGEXP_ESCAPED_CHARS.has(escaped) ? `\\${escaped}` : escaped);
      continue;
    }
    if (char === "*") {
      const before = glob[index - 1];
      let starCount = 1;
      while (glob[index + 1] === "*") {
        starCount += 1;
        index += 1;
      }
      if (starCount > 1) {
        const after = glob[index + 1];
        if (after === "/") {
          tokens.push(before === "/" ? "((.+/)|)" : "(.*/)");
          index += 1;
        } else {
          tokens.push("(.*)");
        }
      } else {
        tokens.push("([^/]*)");
      }
      continue;
    }
    if (char === "{") {
      if (inGroup) throw new Error(`Invalid stub url glob ${JSON.stringify(glob)}: nested '{'`);
      inGroup = true;
      tokens.push("(");
      continue;
    }
    if (char === "}") {
      if (!inGroup) throw new Error(`Invalid stub url glob ${JSON.stringify(glob)}: unmatched '}'`);
      inGroup = false;
      tokens.push(")");
      continue;
    }
    if (char === "," && inGroup) {
      tokens.push("|");
      continue;
    }
    tokens.push(REGEXP_ESCAPED_CHARS.has(char) ? `\\${char}` : char);
  }
  if (inGroup) throw new Error(`Invalid stub url glob ${JSON.stringify(glob)}: unmatched '{'`);
  tokens.push("$");
  return new RegExp(tokens.join(""));
}

const templatePattern = /\{\{[^}]*\}\}/u;
const secretReferencePattern = /^\s*secret:[A-Za-z0-9_.:-]+\s*$/u;

function containsInterpolation(value: unknown): boolean {
  if (typeof value === "string") {
    return templatePattern.test(value) || secretReferencePattern.test(value);
  }
  if (Array.isArray(value)) return value.some(containsInterpolation);
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).some(containsInterpolation);
  }
  return false;
}

export function recipeNetworkStubUsesInterpolation(value: unknown): boolean {
  return containsInterpolation(value);
}

export const recipeNetworkStubSchema = z
  .object({
    url: z.string().min(1).max(RECIPE_NETWORK_STUB_LIMITS.maxUrlLength),
    method: z
      .preprocess(
        (value) => (typeof value === "string" ? value.toUpperCase() : value),
        z.enum(RECIPE_NETWORK_STUB_METHODS),
      )
      .optional(),
    status: z.number().int().min(200).max(599).optional(),
    json: z.unknown().optional(),
    delayMs: z.number().int().min(0).max(RECIPE_NETWORK_STUB_LIMITS.maxDelayMs).optional(),
  })
  .strict()
  .superRefine((stub, issue) => {
    if (/\s/u.test(stub.url)) {
      issue.addIssue({ code: "custom", path: ["url"], message: "url must not contain whitespace" });
    }
    if (!/^(?:\*|[A-Za-z][A-Za-z0-9+.-]*:)/u.test(stub.url)) {
      issue.addIssue({
        code: "custom",
        path: ["url"],
        message: "url must be an absolute URL or a glob beginning with *",
      });
    }
    try {
      recipeNetworkStubGlobToRegex(stub.url);
    } catch (error) {
      issue.addIssue({
        code: "custom",
        path: ["url"],
        message: error instanceof Error ? error.message : "url glob is invalid",
      });
    }
    if (Object.hasOwn(stub, "json")) {
      try {
        measureBoundedJsonValue(stub.json, {
          maxDepth: 8,
          maxStringBytes: 4096,
          maxArrayItems: 200,
          maxObjectEntries: 100,
          maxNodes: 1000,
          maxSerializedBytes: RECIPE_NETWORK_STUB_LIMITS.maxJsonSerializedBytes,
        });
      } catch (error) {
        issue.addIssue({
          code: "custom",
          path: ["json"],
          message: error instanceof Error ? error.message : "json is unsupported",
        });
      }
    }
    if (
      containsInterpolation(stub.url) ||
      (Object.hasOwn(stub, "json") && containsInterpolation(stub.json))
    ) {
      issue.addIssue({
        code: "custom",
        message: "stub values are static; interpolation and secret references are not allowed",
      });
    }
  });

export const recipeNetworkStubsSchema = z
  .array(recipeNetworkStubSchema)
  .max(RECIPE_NETWORK_STUB_LIMITS.maxStubs);

/** Stable public evidence for one fixture. The body itself stays in the
 * version-controlled test file; evidence records enough shape to correlate a
 * fired response without copying potentially large static JSON into every
 * artifact. */
export function recipeNetworkStubSummary(stub: RecipeNetworkStub, index: number) {
  return {
    index,
    url: stub.url,
    ...(stub.method ? { method: stub.method } : {}),
    status: stub.status ?? 200,
    ...(stub.delayMs ? { delayMs: stub.delayMs } : {}),
    json: Object.hasOwn(stub, "json")
      ? stub.json === null
        ? "null"
        : Array.isArray(stub.json)
          ? "array"
          : typeof stub.json
      : "absent",
  };
}
