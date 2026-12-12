import { describe, expect, it } from "vitest";
import { operationDefinition } from "@relay/protocol";
import { emptyPairedWorkspace } from "./paired-configuration";
import {
  campaignCaseMatchesRequest,
  profileTargetsFromStarts,
  startOwnedTestRun,
  startPairedTestBatch,
  testStartRequests,
  type CombineStartBody,
} from "./start-owned-test-run";
import { parsePairedConfigurationWorkspace } from "./paired-configuration";

const workspace = parsePairedConfigurationWorkspace(
  JSON.stringify({
    schemaVersion: 1,
    updatedAt: 1,
    rows: [
      {
        id: "a",
        name: "Admin desktop",
        browserId: "chrome-1",
        browserName: "Chrome",
        engine: "chromium",
        accountId: "acct-admin",
        accountRevision: "4",
      },
      {
        id: "b",
        name: "Member desktop",
        browserId: "chrome-1",
        browserName: "Chrome",
        engine: "chromium",
        accountId: "acct-member",
        accountRevision: "7",
      },
      {
        id: "c",
        name: "Signed out",
        browserId: "webkit-1",
        browserName: "WebKit",
        engine: "webkit",
        signedOutAttested: true,
      },
    ],
  }),
);

describe("start owned test runs", () => {
  it("keeps prompt overrides on one frozen test start and refuses unsupported batch overrides", () => {
    const variables = { chat_prompt: "A distinct prompt" };
    const input = {
      workspace: emptyPairedWorkspace(),
      testId: "chat",
      appMapId: "grok",
      documentRevision: 12,
      targetId: "phone",
      variables,
    };
    const request = testStartRequests(input)[0]!;
    expect(request).toMatchObject({ documentRevision: 12, targetId: "phone", variables });
    expect(request.variables).not.toBe(variables);
    expect(() => testStartRequests({ ...input, workspace, usePairedWorkspace: true })).toThrow(
      "single device",
    );
  });

  it("uses the paired compiler instead of a single target when the workspace is selected", () => {
    const requests = testStartRequests({
      usePairedWorkspace: true,
      workspace,
      testId: "checkout",
      appMapId: "app-1",
      documentRevision: 8,
      targetId: "ignored-pixel",
    });
    expect(requests.map((request) => request.targetId)).toEqual([
      "chrome-1",
      "chrome-1",
      "webkit-1",
    ]);
    expect(requests.map((request) => request.account)).toEqual([
      { kind: "fixture", accountId: "acct-admin", accountRevision: "4" },
      { kind: "fixture", accountId: "acct-member", accountRevision: "7" },
      { kind: "signed-out", attested: true },
    ]);
    expect(requests[0]).not.toEqual(requests[1]);
    expect(requests.map((request) => request.documentRevision)).toEqual([8, 8, 8]);
    expect(
      testStartRequests({
        workspace: emptyPairedWorkspace(),
        testId: "checkout",
        appMapId: "app-1",
        documentRevision: 8,
        targetId: "pixel",
      }),
    ).toEqual([{ testId: "checkout", appMapId: "app-1", documentRevision: 8, targetId: "pixel" }]);
  });

  it("starts a single request through the ordinary run path", async () => {
    const started: string[] = [];
    const result = await startOwnedTestRun({
      requests: [{ testId: "checkout", appMapId: "app-1", targetId: "pixel" }],
      start: async (request) => {
        started.push(request.targetId ?? "");
        return {
          status: "queued",
          workflow: { workflowId: "wf-pixel" },
          run: { runId: "run-pixel" },
        } as never;
      },
      inspect: async (workflowId) =>
        ({
          status: "running",
          workflow: { workflowId },
          run: { runId: "run-pixel" },
        }) as never,
      remember: async () => undefined,
    });
    expect(started).toEqual(["pixel"]);
    expect(result.children.map((child) => child.status)).toEqual(["started"]);
    expect(result.batchId).toBeUndefined();
  });

  it("refuses to loop start() for multiple pairs without one durable Batch", async () => {
    const started: string[] = [];
    await expect(
      startOwnedTestRun({
        requests: testStartRequests({
          usePairedWorkspace: true,
          workspace,
          testId: "checkout",
          appMapId: "app-1",
          targetId: "ignored",
        }),
        start: async (request) => {
          started.push(request.targetId ?? "");
          return { status: "queued" } as never;
        },
        inspect: async () => ({ status: "running" }) as never,
        remember: async () => undefined,
      }),
    ).rejects.toThrow(/durable Batch/i);
    expect(started).toEqual([]);
  });

  it("starts every compiled pair through one Combine campaign", async () => {
    const requests = testStartRequests({
      usePairedWorkspace: true,
      workspace,
      testId: "checkout",
      appMapId: "app-1",
      documentRevision: 8,
      targetId: "ignored",
      profiles: [
        { id: "profile-admin", targetId: "chrome-1", account: { id: "acct-admin" } },
        { id: "profile-member", targetId: "chrome-1", account: { id: "acct-member" } },
        { id: "profile-out", targetId: "webkit-1" },
      ],
    });
    expect(requests.map((request) => request.targetProfileId)).toEqual([
      "profile-admin",
      "profile-member",
      "profile-out",
    ]);
    const started: string[] = [];
    const bodies: unknown[] = [];
    const result = await startOwnedTestRun({
      requests,
      start: async (request) => {
        started.push(request.targetId ?? "");
        return { status: "queued" } as never;
      },
      inspect: async () => {
        throw new Error("must not inspect children of a Batch");
      },
      remember: async () => undefined,
      startBatch: (batchRequests) =>
        startPairedTestBatch({
          requests: batchRequests,
          combineStart: async (body) => {
            bodies.push(body);
            return {
              campaign: {
                id: "batch-pairs",
                cases: [
                  {
                    cellId: "cell-admin",
                    executionCaseId: "case-admin",
                    status: "queued",
                    targetProfileId: "profile-admin",
                    target: { targetId: "chrome-1" },
                    engine: "chromium",
                    account: {
                      kind: "fixture",
                      accountId: "acct-admin",
                      accountRevision: "4",
                    },
                    runId: "run-admin",
                  },
                  {
                    cellId: "cell-member",
                    executionCaseId: "case-member",
                    status: "blocked",
                    targetProfileId: "profile-member",
                    target: { targetId: "chrome-1" },
                    engine: "chromium",
                    account: {
                      kind: "fixture",
                      accountId: "acct-member",
                      accountRevision: "7",
                    },
                  },
                  {
                    cellId: "cell-out",
                    executionCaseId: "case-out",
                    status: "pending",
                    targetProfileId: "profile-out",
                    target: { targetId: "webkit-1" },
                    engine: "webkit",
                    account: { kind: "signed-out", attested: true },
                  },
                ],
              },
            };
          },
        }),
    });
    expect(started).toEqual([]);
    expect(bodies).toEqual([
      {
        appMapId: "app-1",
        testId: "checkout",
        executionMode: "all",
        expectedRevision: 8,
        profileTargets: profileTargetsFromStarts(requests),
      },
    ]);
    expect(result.batchId).toBe("batch-pairs");
    expect(result.children.map((child) => child.status)).toEqual([
      "started",
      "blocked",
      "untouched",
    ]);
    expect(profileTargetsFromStarts(requests).map((item) => item.account)).toEqual([
      { kind: "fixture", accountId: "acct-admin", accountRevision: "4" },
      { kind: "fixture", accountId: "acct-member", accountRevision: "7" },
      { kind: "signed-out", attested: true },
    ]);
    expect(
      new Set(profileTargetsFromStarts(requests).map((item) => JSON.stringify(item.account))).size,
    ).toBe(3);
    expect(() => operationDefinition("job.combine.start").input.parse(bodies[0])).not.toThrow();
  });

  it("matches Batch children by account when cases keep runtime profile ids", async () => {
    const requests = testStartRequests({
      usePairedWorkspace: true,
      workspace,
      testId: "checkout",
      appMapId: "app-1",
      targetId: "ignored",
      profiles: [
        { id: "profile-admin", targetId: "chrome-1", account: { id: "acct-admin" } },
        { id: "profile-member", targetId: "chrome-1", account: { id: "acct-member" } },
        { id: "profile-out", targetId: "webkit-1" },
      ],
    });
    const result = await startPairedTestBatch({
      requests,
      combineStart: async (body) => {
        expect(() => operationDefinition("job.combine.start").input.parse(body)).not.toThrow();
        return {
          campaign: {
            id: "batch-runtime-profiles",
            cases: [
              {
                cellId: "cell-member",
                executionCaseId: "case-member",
                status: "blocked",
                targetProfileId: "profile-member",
                target: { targetId: "chrome-1" },
                account: {
                  kind: "fixture",
                  accountId: "acct-member",
                  accountRevision: "7",
                },
                engine: "chromium",
              },
              {
                cellId: "cell-out",
                executionCaseId: "case-out",
                status: "pending",
                targetProfileId: "profile-out",
                target: { targetId: "webkit-1" },
                account: { kind: "signed-out", attested: true },
                engine: "webkit",
              },
              {
                cellId: "cell-admin",
                executionCaseId: "case-admin",
                status: "queued",
                targetProfileId: "profile-admin",
                target: { targetId: "chrome-1" },
                account: {
                  kind: "fixture",
                  accountId: "acct-admin",
                  accountRevision: "4",
                },
                engine: "chromium",
                runId: "run-admin",
              },
            ],
          },
        };
      },
    });
    expect(result.batchId).toBe("batch-runtime-profiles");
    expect(result.children.map((child) => child.status)).toEqual([
      "started",
      "blocked",
      "untouched",
    ]);
    expect(result.children[0]?.state?.run?.runId).toBe("run-admin");
  });

  it("does not treat a Batch with no scheduled cells as a successful expansion", async () => {
    const requests = testStartRequests({
      usePairedWorkspace: true,
      workspace,
      testId: "checkout",
      appMapId: "app-1",
      targetId: "ignored",
      profiles: [
        { id: "profile-admin", targetId: "chrome-1", account: { id: "acct-admin" } },
        { id: "profile-member", targetId: "chrome-1", account: { id: "acct-member" } },
        { id: "profile-out", targetId: "webkit-1" },
      ],
    });
    const result = await startPairedTestBatch({
      requests,
      combineStart: async () => ({ campaign: { id: "batch-empty", cases: [] } }),
    });
    expect(result.batchId).toBe("batch-empty");
    expect(result.recovery?.detail).toMatch(/without scheduled children/i);
    expect(result.children.map((child) => child.status)).toEqual([
      "untouched",
      "untouched",
      "untouched",
    ]);
  });

  it("carries the selected build and does not borrow a reordered child", async () => {
    const requests = testStartRequests({
      usePairedWorkspace: true,
      workspace,
      testId: "checkout",
      appMapId: "app-1",
      targetId: "ignored",
      sourceRevision: { vcs: "git", sha: "abcdef1" },
      profiles: [
        { id: "profile-admin", targetId: "chrome-1", account: { id: "acct-admin" } },
        { id: "profile-member", targetId: "chrome-1", account: { id: "acct-member" } },
        { id: "profile-out", targetId: "webkit-1" },
      ],
    }).slice(0, 2);
    const bodies: CombineStartBody[] = [];
    const result = await startPairedTestBatch({
      requests,
      combineStart: async (body) => {
        bodies.push(body);
        return {
          campaign: {
            id: "batch-reordered",
            cases: [
              {
                cellId: "other",
                status: "queued",
                target: { targetId: "chrome-1" },
                engine: "firefox",
                account: {
                  kind: "fixture",
                  accountId: "acct-admin",
                  accountRevision: "4",
                },
                runId: "run-wrong-engine",
              },
            ],
          },
        };
      },
    });
    expect(bodies[0]?.sourceRevision).toEqual({ vcs: "git", sha: "abcdef1" });
    expect(result.children.map((child) => child.status)).toEqual(["mismatched", "mismatched"]);
    expect(result.children[0]?.state?.run?.runId).toBeUndefined();
  });

  it("does not let the same account on two browsers steal a reordered neighbor", async () => {
    const requests = [
      {
        testId: "checkout",
        appMapId: "app-1",
        targetId: "chrome-1",
        targetProfileId: "profile-chrome",
        engine: "chromium" as const,
        account: { kind: "fixture" as const, accountId: "acct-member", accountRevision: "7" },
      },
      {
        testId: "checkout",
        appMapId: "app-1",
        targetId: "firefox-1",
        targetProfileId: "profile-firefox",
        engine: "firefox" as const,
        account: { kind: "fixture" as const, accountId: "acct-member", accountRevision: "7" },
      },
    ];
    const result = await startPairedTestBatch({
      requests,
      combineStart: async () => ({
        campaign: {
          id: "batch-two-browsers",
          cases: [
            {
              cellId: "cell-firefox",
              executionCaseId: "case-firefox",
              targetProfileId: "profile-firefox",
              status: "queued",
              target: { targetId: "firefox-1" },
              engine: "firefox",
              account: { kind: "fixture", accountId: "acct-member", accountRevision: "7" },
              runId: "run-firefox",
            },
            {
              cellId: "cell-chrome",
              executionCaseId: "case-chrome",
              targetProfileId: "profile-chrome",
              status: "queued",
              target: { targetId: "chrome-1" },
              engine: "chromium",
              account: { kind: "fixture", accountId: "acct-member", accountRevision: "7" },
              runId: "run-chrome",
            },
          ],
        },
      }),
    });
    expect(result.children.map((child) => child.state?.run?.runId)).toEqual([
      "run-chrome",
      "run-firefox",
    ]);
    expect(
      campaignCaseMatchesRequest(
        { target: { targetId: "chrome-1" }, engine: "chromium", account: requests[0]!.account },
        requests[1]!,
      ),
    ).toBe(false);
  });

  it("does not treat a returned engine without an account as an account-bound match", () => {
    expect(
      campaignCaseMatchesRequest(
        { target: { targetId: "chrome-1" }, engine: "chromium" },
        {
          testId: "checkout",
          appMapId: "app-1",
          targetId: "chrome-1",
          engine: "chromium",
          account: { kind: "fixture", accountId: "acct-member", accountRevision: "7" },
        },
      ),
    ).toBe(false);
  });

  it("matches equivalent account objects regardless of property order", () => {
    expect(
      campaignCaseMatchesRequest(
        {
          cellId: "cell-chrome",
          executionCaseId: "case-chrome",
          targetProfileId: "profile-chrome",
          target: { targetId: "chrome-1" },
          engine: "chromium",
          account: { accountRevision: "7", kind: "fixture", accountId: "acct-member" },
        },
        {
          testId: "checkout",
          appMapId: "app-1",
          targetId: "chrome-1",
          targetProfileId: "profile-chrome",
          engine: "chromium",
          account: { kind: "fixture", accountId: "acct-member", accountRevision: "7" },
        },
      ),
    ).toBe(true);
  });

  it("keeps the same account on two viewports distinct after reversed results", () => {
    const desktop = {
      testId: "checkout",
      appMapId: "app-1",
      targetId: "chrome-1",
      targetProfileId: "desktop",
      engine: "chromium" as const,
      account: { kind: "fixture" as const, accountId: "acct-member", accountRevision: "7" },
    };
    const mobile = {
      ...desktop,
      targetProfileId: "mobile",
    };
    const cases = [
      {
        cellId: "cell-mobile",
        executionCaseId: "case-mobile",
        targetProfileId: "mobile",
        target: { targetId: "chrome-1" },
        engine: "chromium" as const,
        account: desktop.account,
        status: "queued",
        runId: "run-mobile",
      },
      {
        cellId: "cell-desktop",
        executionCaseId: "case-desktop",
        targetProfileId: "desktop",
        target: { targetId: "chrome-1" },
        engine: "chromium" as const,
        account: desktop.account,
        status: "queued",
        runId: "run-desktop",
      },
    ];
    expect(campaignCaseMatchesRequest(cases[0]!, desktop)).toBe(false);
    expect(campaignCaseMatchesRequest(cases[1]!, desktop)).toBe(true);
    expect(campaignCaseMatchesRequest(cases[0]!, mobile)).toBe(true);
    expect(campaignCaseMatchesRequest(cases[1]!, mobile)).toBe(false);
  });

  it("does not treat an omitted source revision as a wildcard for a build-bound request", () => {
    expect(
      campaignCaseMatchesRequest(
        {
          cellId: "cell-chrome",
          executionCaseId: "case-chrome",
          targetProfileId: "profile-chrome",
          target: { targetId: "chrome-1" },
          engine: "chromium",
          account: { kind: "fixture", accountId: "acct-member", accountRevision: "7" },
        },
        {
          testId: "checkout",
          appMapId: "app-1",
          targetId: "chrome-1",
          targetProfileId: "profile-chrome",
          engine: "chromium",
          account: { kind: "fixture", accountId: "acct-member", accountRevision: "7" },
          sourceRevision: { vcs: "git", sha: "abcdef1" },
        },
      ),
    ).toBe(false);
  });

  it("treats missing or duplicate executionCaseId as unverifiable", () => {
    const request = {
      testId: "checkout",
      appMapId: "app-1",
      targetId: "chrome-1",
      targetProfileId: "profile-chrome",
      engine: "chromium" as const,
      account: { kind: "fixture" as const, accountId: "acct-member", accountRevision: "7" },
    };
    expect(
      campaignCaseMatchesRequest(
        {
          cellId: "cell-chrome",
          targetProfileId: "profile-chrome",
          target: { targetId: "chrome-1" },
          engine: "chromium",
          account: request.account,
        },
        request,
      ),
    ).toBe(false);
    expect(
      campaignCaseMatchesRequest(
        {
          cellId: "cell-chrome",
          executionCaseId: "foreign-case",
          targetProfileId: "other-profile",
          target: { targetId: "chrome-1" },
          engine: "chromium",
          account: request.account,
        },
        request,
      ),
    ).toBe(false);
  });
});

it("never carries consent across request changes, including target kind, inputs, or a batch", async () => {
  const original = {
    testId: "shop",
    appMapId: "checkout",
    documentRevision: 3,
    targetId: "chrome",
    targetKind: "browser" as const,
    variables: { note: "original" },
  };
  let starts = 0;
  const services = {
    start: async () => {
      starts++;
      return {
        status: "blocked" as const,
        recovery: {
          code: "risk-confirmation-required" as const,
          retryable: true,
          title: "Review",
          detail: "Test uses AI actions.",
          recovery: "Review this run.",
        },
        riskReview: {
          reasons: ["Test uses AI actions."],
          externalEffects: [],
          cleanupRequired: false,
        },
      };
    },
    inspect: async () => {
      throw new Error("No inspection for blocked starts");
    },
    remember: async () => {
      throw new Error("No run to remember");
    },
    startBatch: async () => {
      throw new Error("No batch allowed");
    },
  };
  const confirmedReview = await startOwnedTestRun({ ...services, requests: [original] });
  for (const requests of [
    [{ ...original, documentRevision: 4 }],
    [{ ...original, targetKind: "device" as const }],
    [{ ...original, targetProfileId: "admin" }],
    [{ ...original, targetId: "other" }],
    [{ ...original, sourceRevision: { vcs: "git" as const, sha: "abcdef12345" } }],
    [{ ...original, startup: { mode: "cold" as const } }],
    [{ ...original, variables: { note: "changed" } }],
    [original, original],
  ]) {
    const result = await startOwnedTestRun({ ...services, requests, confirmedReview });
    expect(result.recovery?.code).toBe("revision-changed");
  }
  expect(starts).toBe(1);
});
