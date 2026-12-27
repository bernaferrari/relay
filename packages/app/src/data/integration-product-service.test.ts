import { describe, expect, it } from "vitest";
import {
  agentHandoff,
  composeProductIssue,
  createIntegrationsProductService,
} from "./integration-product-service";

describe("integration and issue handoff product service", () => {
  it("reports only provable workspace/provider capability state", async () => {
    const requests: Request[] = [];
    const target = { provider: "slack", destination: "C00ABCDE" } as const;
    const service = createIntegrationsProductService({
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        return Response.json(
          request.method === "GET"
            ? { destinations: [target] }
            : { reference: "555.1234", duplicate: false },
        );
      },
      platform: "web",
      getServerUrl: () => "http://127.0.0.1:8787",
      storage: { get: () => null, set: () => {} },
    });
    const integrations = await service.list();
    expect(integrations.find(({ provider }) => provider === "relay")).toMatchObject({
      state: "connected",
      capabilities: ["workspace"],
    });
    expect(integrations.some(({ provider }) => provider === "github")).toBe(false);
    expect(integrations.find(({ provider }) => provider === "slack")).toMatchObject({
      state: "server-managed",
      target,
      capabilities: ["messages"],
    });
    expect(JSON.stringify(integrations)).not.toMatch(/token|secret|credential/iu);
    expect(requests.map((request) => request.method)).toEqual(["GET"]);
    expect(
      await service.deliver({
        target,
        source: { kind: "run", id: "run-1" },
        title: "Checkout",
        body: "Edited password=not-for-slack",
        confirmation: "send-reviewed-draft",
      }),
    ).toEqual({ reference: "555.1234", duplicate: false });
    expect(requests[1]?.url).toBe("http://127.0.0.1:8787/issues/deliver");
    expect(requests[1]?.method).toBe("POST");
    expect(await requests[1]?.json()).toMatchObject({
      target,
      body: "Edited password=[redacted]",
      confirmation: "send-reviewed-draft",
    });
  });

  it("loads Jira links from Relay and requests only the selected status on refresh", async () => {
    const requests: Request[] = [];
    const target = { provider: "jira", destination: "acme/QA" } as const;
    const source = { kind: "batch", id: "batch & smoke" } as const;
    const issue = { target, reference: "QA-12" };
    const status = { name: "Resolved", checkedAt: 1760000000000 };
    const service = createIntegrationsProductService({
      fetch: async (input, init) => {
        const request = new Request(input, init);
        requests.push(request);
        const path = new URL(request.url).pathname;
        if (path === "/issues/destinations") return Response.json({ destinations: [target] });
        if (path === "/issues/links") return Response.json({ issues: [issue] });
        return Response.json(status);
      },
      platform: "web",
      getServerUrl: () => "http://127.0.0.1:8787",
      storage: { get: () => null, set: () => {} },
    });
    expect(await service.list()).toContainEqual(expect.objectContaining({ target, name: "Jira" }));
    expect(await service.links(source)).toEqual([issue]);
    expect(requests.map(({ method }) => method)).toEqual(["GET", "GET"]);
    expect(Object.fromEntries(new URL(requests[1]!.url).searchParams)).toEqual(source);
    expect(await service.refreshStatus({ ...issue, source })).toEqual(status);
    expect(requests[2]!.method).toBe("POST");
    expect(requests[2]!.url).toBe("http://127.0.0.1:8787/issues/status");
    expect(await requests[2]!.json()).toEqual({ ...issue, source });
  });

  it("composes a redacted run handoff and never creates a delivery payload", () => {
    const draft = composeProductIssue({
      kind: "run",
      report: {
        runId: "run-1",
        title: "Checkout failed",
        outcome: "product-failure",
        cause: "password=super-secret at https://example.test/path?token=private",
        category: "assertion",
        firstEvidence: { label: "Error screenshot" },
        timeline: [{ id: "step-1", index: 0, title: "Submit", state: "failed", evidenceCount: 1 }],
        evidence: [
          {
            id: "screenshot",
            label: "Screenshot",
            count: 1,
            detail: "Captured",
            summary: "One frame",
            inspectable: true,
            items: [],
          },
        ],
      },
    });
    expect(draft).toMatchObject({
      source: { kind: "run", id: "run-1" },
      delivery: { state: "draft-only", supportedMutation: false },
      redaction: { applied: true },
    });
    expect(draft.body).not.toContain("super-secret");
    expect(draft.body).not.toContain("token=private");
    expect(draft.body).toContain("[redacted]");
  });

  it("supports Batch handoff sources without exposing raw evidence", () => {
    const batch = composeProductIssue({
      kind: "batch",
      report: {
        id: "batch-1",
        title: "Smoke matrix",
        status: "completed-with-problems",
        createdAt: 1,
        updatedAt: 2,
        totalCases: 2,
        completedCases: 2,
        passedCases: 1,
        failedCases: 1,
        pendingCases: 0,
        targetNames: ["Chrome"],
        runIds: ["run-1"],
        cases: [
          {
            id: "case-1",
            index: 0,
            phase: "coverage",
            status: "failed",
            values: {},
            error: "assertion failed",
          },
        ],
        navigation: { route: "/batches/batch-1", href: "/batches/batch-1" },
        report: {
          headline: "1 case needs attention",
          detail: "1 passed · 1 failed",
          executionLine: "1 passed, 1 check failed",
          checksLine: "1 passed, 1 check failed",
          coverageLine: "1 of 2 planned cases verified",
        },
      },
    });
    expect(batch.source).toEqual({ kind: "batch", id: "batch-1" });
    expect(batch.body).not.toMatch(/rootDir|jobIds/iu);
  });
});

it("copies a bounded reproduction and only redacted evidence references", () => {
  const text = agentHandoff({
    runId: "run-1",
    title: "Booking",
    testId: "test-1",
    outcome: "product-failure",
    evidence: [],
    timeline: [
      {
        id: "check",
        title: "Receipt",
        index: 1,
        state: "failed",
        expected: "Confirmed",
        observed: "Sold out",
        framePaths: ["https://example.com/frame?token=private"],
        evidenceCount: 1,
      },
    ],
  });
  expect(text).toContain("relay run test-1");
  expect(text).toContain("relay inspect run-1");
  expect(text).toContain("Expected: Confirmed");
  expect(text).toContain("Observed: Sold out");
  expect(text).not.toContain("private");
});
