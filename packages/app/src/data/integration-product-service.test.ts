import { describe, expect, it } from "vitest";
import {
  agentHandoff,
  composeProductIssue,
  createIntegrationsProductService,
} from "./integration-product-service";

describe("integration and issue handoff product service", () => {
  it("reports only provable workspace/provider capability state", async () => {
    const service = createIntegrationsProductService({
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
      state: "unsupported",
    });
    expect(JSON.stringify(integrations)).not.toMatch(/token|secret|credential/iu);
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
