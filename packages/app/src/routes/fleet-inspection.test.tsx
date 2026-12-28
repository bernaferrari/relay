import { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { it, expect, vi } from "vitest";
import { type FleetInspection, type FleetWorker } from "@relay/protocol/fleet";
import { InspectTest, maintenanceSignal } from "./fleet-inspection";
import { pendingRelease } from "./fleet-agent";

const focus = { jobId: "nightly", digest: "a".repeat(64), index: 1, caseHash: "b".repeat(64) };
const before = {
  jobId: "earlier",
  digest: "c".repeat(64),
  index: 1,
  durationMs: 500,
  createdAt: 100,
  sameBuild: true,
  sameProject: true,
  passed: true,
  available: true,
};
const info: FleetInspection = {
  focus,
  reportHash: "4".repeat(64),
  result: "review",
  category: "selector",
  durationMs: 3100,
  mixed: false,
  truncated: false,
  attempts: [
    {
      index: 1,
      status: "failed",
      cleaned: true,
      durationMs: 3100,
      steps: [
        { index: 1, operation: "launch", status: "passed", durationMs: 400, atMs: 0 },
        { index: 2, operation: "tap", status: "failed", durationMs: 2700, atMs: 400 },
      ],
    },
  ],
  media: [
    { type: "image/png", hash: "1".repeat(64), step: 1, attempt: 1 },
    { type: "image/png", hash: "2".repeat(64), step: 2, attempt: 1 },
    { type: "text/plain", hash: "3".repeat(64), attempt: 1, step: 2, atMs: 410 },
  ],
  history: [before],
};
it("separates mixed attempts and same-build flakes from regressions, timing changes and infrastructure", () => {
  const title = (changes: Partial<FleetInspection>) =>
    maintenanceSignal({ ...info, ...changes }).title;
  expect(title({})).toBe("Possible flake");
  expect(title({ history: [], mixed: true })).toBe("Possible flake");
  expect(title({ history: [{ ...before, sameProject: false }] })).toBe("Needs review");
  expect(title({ history: [{ ...before, sameBuild: false }] })).toBe("Previously passing");
  expect(title({ history: [{ ...before, passed: false }] })).toBe("Recurring failure");
  expect(title({ history: [before, before], result: "passed" })).toBe("Passed");
  expect(title({ history: [before, before, before], result: "passed" })).toBe("Slower than usual");
  expect(title({ result: "blocked", mixed: true })).toBe("Inconclusive result");
});

it("binds each screenshot to the selected step and includes the approved run in the repair command", async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host),
    client = new QueryClient();
  const read = vi.fn(async () => info);
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <InspectTest focus={focus} read={read} />
        </QueryClientProvider>,
      ),
    );
    expect(read).not.toHaveBeenCalled();
    await act(async () => host.querySelector("button")!.click());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(read).toHaveBeenCalledWith(focus);
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("img")?.src).toContain("asset=" + info.media[1]!.hash);
    expect(dialog.querySelector("a")?.href).toContain("asset=" + info.media[2]!.hash);
    expect(dialog.querySelector("a")?.textContent).toContain("Step 2 · +410 ms");
    expect(dialog.querySelector("a")?.getAttribute("aria-current")).toBe("step");
    const buttons = Array.from(dialog.querySelectorAll("button"));
    await act(async () => buttons.find((b) => b.textContent?.includes("launch"))!.click());
    expect(dialog.querySelector("img")?.src).toContain("asset=" + info.media[0]!.hash);
    expect(dialog.querySelector("a")?.hasAttribute("aria-current")).toBe(false);
    await act(async () => buttons.find((b) => b.textContent === "Screenshot 2")!.click());
    expect(dialog.querySelector("img")?.src).toContain("asset=" + info.media[1]!.hash);
    expect(dialog.textContent).toContain("--plan-digest " + focus.digest);
    expect(dialog.textContent).toContain("--case-hash " + focus.caseHash);
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
it("keeps a paired worker paused until its release is confirmed and healthy", () => {
  const now = 100000;
  const worker: FleetWorker = {
    id: "mac",
    targets: ["macOS"],
    seenAt: null,
    draining: true,
    online: false,
  };
  const agent = {
    paired: true,
    profiles: ["stable"],
    seenAt: now,
    current: "stable",
    desired: "stable",
  };
  expect(pendingRelease(worker, now)).toBe(false);
  expect(pendingRelease({ ...worker, agent }, now)).toBe(false);
  expect(pendingRelease({ ...worker, agent }, now + 45000)).toBe(true);
  for (const change of [
    { desired: "candidate" },
    { seenAt: undefined },
    { issue: "start" as const },
  ]) {
    expect(pendingRelease({ ...worker, agent: { ...agent, ...change } }, now)).toBe(true);
  }
});
