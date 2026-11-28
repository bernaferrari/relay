import type { BrowserContext } from "playwright-core";
import {
  recipeNetworkStubGlobToRegex,
  recipeNetworkStubSummary,
  type RecipeNetworkStub,
} from "@relay/protocol";

const MAX_STUB_INVOCATIONS = 100;

export type BrowserNetworkStubInvocation = {
  method: string;
  url: string;
  at: number;
};

export type BrowserNetworkStubRuntime = {
  stub: RecipeNetworkStub;
  fired: number;
  invocations: BrowserNetworkStubInvocation[];
  invocationsDropped: number;
};

export type BrowserNetworkStubEvidence = ReturnType<typeof recipeNetworkStubSummary> & {
  fired: number;
  invocations: BrowserNetworkStubInvocation[];
  invocationsDropped: number;
};

export function browserNetworkStubEvidence(
  runtime: BrowserNetworkStubRuntime,
  index: number,
): BrowserNetworkStubEvidence {
  return {
    ...recipeNetworkStubSummary(runtime.stub, index),
    fired: runtime.fired,
    invocations: structuredClone(runtime.invocations),
    invocationsDropped: runtime.invocationsDropped,
  };
}

function stableValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, entry]) => [key, stableValue(entry)]),
  );
}

/** Compare semantic fixture identity independent of YAML object key order. */
export function sameRecipeNetworkStubs(
  left: readonly RecipeNetworkStub[],
  right: readonly RecipeNetworkStub[],
): boolean {
  return JSON.stringify(stableValue(left)) === JSON.stringify(stableValue(right));
}

function recordInvocation(
  runtime: BrowserNetworkStubRuntime,
  invocation: BrowserNetworkStubInvocation,
): void {
  runtime.fired += 1;
  if (runtime.invocations.length >= MAX_STUB_INVOCATIONS) {
    runtime.invocationsDropped += 1;
    return;
  }
  runtime.invocations.push(invocation);
}

/**
 * Install deterministic fixtures before any test-controlled navigation. YAML
 * order is first-match-wins, with `method` part of the match. One catch-all
 * Playwright route makes that ordering explicit; requests matching no fixture
 * are continued to the network unchanged.
 */
export async function installBrowserNetworkStubs(
  context: BrowserContext,
  stubs: readonly RecipeNetworkStub[],
): Promise<BrowserNetworkStubRuntime[]> {
  const runtimes = stubs.map((stub) => ({
    stub: structuredClone(stub),
    fired: 0,
    invocations: [] as BrowserNetworkStubInvocation[],
    invocationsDropped: 0,
  }));
  const matchers = stubs.map((stub) => recipeNetworkStubGlobToRegex(stub.url));
  if (!stubs.length) return runtimes;
  await context.route("**", async (route) => {
    const request = route.request();
    const method = request.method().toUpperCase();
    const url = request.url();
    const index = stubs.findIndex(
      (stub, candidate) =>
        (!stub.method || stub.method === method) && matchers[candidate]!.test(url),
    );
    if (index < 0) {
      await route.continue().catch(() => undefined);
      return;
    }
    const stub = stubs[index]!;
    const runtime = runtimes[index]!;
    recordInvocation(runtime, { method, url, at: Date.now() });
    if (stub.delayMs) {
      await new Promise((resolve) => setTimeout(resolve, stub.delayMs));
    }
    await route
      .fulfill({
        status: stub.status ?? 200,
        ...(Object.hasOwn(stub, "json") ? { json: stub.json } : {}),
      })
      .catch(() => {
        // Closing the browser while a delayed response is pending must not
        // turn cleanup into an unhandled rejection; the invocation is
        // already visible in evidence.
      });
  });
  return runtimes;
}
