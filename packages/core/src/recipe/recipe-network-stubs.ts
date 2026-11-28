import {
  RECIPE_NETWORK_STUB_METHODS,
  RECIPE_NETWORK_STUB_LIMITS,
  recipeNetworkStubSchema,
  type RecipeNetworkStub,
  type RecipeNetworkStubMethod,
} from "@relay/protocol";

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function firstIssue(error: { issues: Array<{ path: PropertyKey[]; message: string }> }): string {
  const issue = error.issues[0];
  if (!issue) return "is invalid";
  const path = issue.path.map((part) => String(part)).join(".");
  return `${path ? `${path} ` : ""}${issue.message}`;
}

/** Parse and normalize declarative network fixtures from either YAML surface.
 * Method names accept lowercase authoring input but are frozen upper-case so
 * digest identity cannot differ by spelling alone. */
export function parseRecipeNetworkStubs(
  value: unknown,
  label: string,
): RecipeNetworkStub[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);
  if (value.length > RECIPE_NETWORK_STUB_LIMITS.maxStubs) {
    throw new Error(`${label} may contain at most ${RECIPE_NETWORK_STUB_LIMITS.maxStubs} stubs`);
  }
  const stubs = value.map((raw, index): RecipeNetworkStub => {
    const item = `${label}[${index}]`;
    if (!isRecord(raw)) throw new Error(`${item} must be an object`);
    const normalized: Record<string, unknown> = { ...raw };
    if (normalized.method !== undefined) {
      if (typeof normalized.method !== "string") throw new Error(`${item}.method must be text`);
      const method = normalized.method.toUpperCase();
      if (!(RECIPE_NETWORK_STUB_METHODS as readonly string[]).includes(method)) {
        throw new Error(`${item}.method is unsupported`);
      }
      normalized.method = method;
    }
    const parsed = recipeNetworkStubSchema.safeParse(normalized);
    if (!parsed.success) throw new Error(`${item}.${firstIssue(parsed.error)}`);
    const stub = parsed.data as RecipeNetworkStub;
    if ((stub.status === 204 || stub.status === 304) && Object.hasOwn(stub, "json")) {
      throw new Error(`${item}.json is not valid for status ${stub.status}`);
    }
    return structuredClone(stub);
  });
  const matchers = new Set<string>();
  for (const [index, stub] of stubs.entries()) {
    const key = `${stub.method ?? "*"}\0${stub.url}`;
    if (matchers.has(key)) {
      throw new Error(`${label}[${index}] duplicates an earlier stub matcher`);
    }
    matchers.add(key);
  }
  return stubs;
}

export function normalizeRecipeNetworkStubMethod(method: string): RecipeNetworkStubMethod {
  return method.toUpperCase() as RecipeNetworkStubMethod;
}
