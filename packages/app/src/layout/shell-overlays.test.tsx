/** @jsxImportSource react */
import type {
  ProductRunDetail,
  ProductRunSummary,
  ProductTestSummary,
} from "@relay/product/catalog";
import type { ProductTestSummary as RunTestSummary } from "../data/run-product-service";
import { createMemoryHistory } from "@tanstack/react-router";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RelayApp } from "../app";
import type { CatalogProductService } from "../data/catalog-product-service";
import type { DeviceProductService, ProductDevice } from "../data/device-product-service";
import type {
  ProductRecordingState,
  RecordingProductService,
} from "../data/recording-product-service";
import type { RunProductService } from "../data/run-product-service";
import type { Platform } from "../platform/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const roots: Root[] = [];

beforeEach(() => {
  // Shell services are fake. Reject unowned network requests before happy-dom
  // creates a real fetch whose teardown could abort the developer server read.
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("Offline test fixture")));
});

afterEach(async () => {
  await act(async () => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function platform(): Platform {
  return {
    platform: "web",
    getServerUrl: () => "http://127.0.0.1:8787",
    storage: { get: () => null, set: () => undefined, remove: () => undefined },
  };
}

function recording(): RecordingProductService {
  return {
    listApps: async () => [],
    connect: async () => ({ status: "idle", targets: [] }),
    presentTargets: async () => [],
    begin: async () => ({ status: "idle", targets: [] }),
    inspect: async () => ({ status: "idle", targets: [] }),
    getOptimization: async () => ({ proposal: null }),
    getEvidencePreview: async () => null,
    recordCurrent: async () => ({ status: "idle", targets: [] }),
    checkpoint: async () => ({ status: "idle", targets: [] }),
    stop: async () => ({ status: "idle", targets: [] }),
    edit: async () => ({ status: "idle", targets: [] }),
    replay: async () => ({ status: "idle", targets: [] }),
    approve: async () => ({ status: "idle", targets: [] }),
  };
}

function catalog(
  runs: readonly ProductRunSummary[],
  tests: readonly ProductTestSummary[] = [],
  runsUnavailable = false,
  testsUnavailable = false,
  onRunsRead?: () => void,
): CatalogProductService {
  return {
    listTests: async () => {
      if (testsUnavailable) throw new Error("catalog unavailable");
      return tests;
    },
    getTest: async () => undefined,
    listRuns: async () => {
      onRunsRead?.();
      if (runsUnavailable) throw new Error("workspace unavailable");
      return runs;
    },
    getRun: async () => undefined,
  };
}

function productDevice(
  id: string,
  name: string,
  status: ProductDevice["status"],
  platform: ProductDevice["platform"],
): ProductDevice {
  return {
    id,
    name,
    serial: id,
    status,
    platform,
    kind: platform === "browser" ? "Managed browser" : "Physical device",
    runnable: status === "ready",
    device: {
      id,
      serial: id,
      name,
      platform,
      kind: platform === "browser" ? "Managed browser" : "Physical device",
      booted: true,
    },
  };
}

function devices(items: readonly ProductDevice[] = []): DeviceProductService {
  return {
    list: async () => items,
    get: async (deviceId) => items.find((device) => device.id === deviceId),
    actions: async () => [],
    recover: async () => {
      throw new Error("not used in shell overlay tests");
    },
  };
}

async function renderShell(input: {
  runs?: readonly ProductRunSummary[];
  recording?: ProductRecordingState;
  tests?: readonly ProductTestSummary[];
  runsUnavailable?: boolean;
  testsUnavailable?: boolean;
  devices?: readonly ProductDevice[];
  onRunsRead?: () => void;
  runDetail?: Promise<ProductRunDetail | undefined>;
  initialEntries?: string[];
  /** The saved Test a Run page reads for its return link. */
  test?: RunTestSummary;
}) {
  const host = document.createElement("div");
  document.body.append(host);
  const history = createMemoryHistory({ initialEntries: input.initialEntries ?? ["/tests"] });
  const root = createRoot(host);
  roots.push(root);
  const hostPlatform = platform();
  if (input.recording)
    hostPlatform.storage.get = (key) => (key === "activeRecordingWorkflowId" ? "draft-1" : null);
  const recordingService = recording();
  if (input.recording) recordingService.inspect = async () => input.recording!;
  await act(async () => {
    root.render(
      <RelayApp
        platform={hostPlatform}
        history={history}
        productService={recordingService}
        runService={
          {
            getTest: async (testId: string) => (input.test?.id === testId ? input.test : undefined),
            listTargets: async () => [],
            restore: async () => undefined,
            inspectExecution: async () => null,
            getReport: async (runId: string) => ({
              runId,
              testId: "test-1",
              title: "Checkout result",
              timeline: [],
              evidence: [],
            }),
          } as unknown as RunProductService
        }
        catalogService={{
          ...catalog(
            input.runs ?? [],
            input.tests ?? [],
            input.runsUnavailable,
            input.testsUnavailable,
            input.onRunsRead,
          ),
          getRun: async () => input.runDetail,
        }}
        deviceService={devices(input.devices ?? [])}
      />,
    );
  });
  await settle();
  return history;
}

async function settle() {
  for (let index = 0; index < 6; index += 1) {
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
  }
}

describe("shell overlays", () => {
  it("skips to the main region without replacing the current route", async () => {
    const history = await renderShell({ initialEntries: ["/devices"], devices: [] });
    const skip = [...document.querySelectorAll<HTMLAnchorElement>("a")].find(
      (link) => link.textContent === "Skip to content",
    )!;
    const event = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => {
      skip.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(true);
    expect(history.location.pathname).toBe("/devices");
    expect(document.activeElement?.id).toBe("main-content");
  });
  it("resolves a directly linked run from its own record even when the cached list misses it", async () => {
    let resolveRun!: (run: ProductRunDetail) => void;
    const runDetail = new Promise<ProductRunDetail>((resolve) => {
      resolveRun = resolve;
    });
    await renderShell({ initialEntries: ["/runs/new-run?app=wrong-app"], runs: [], runDetail });
    const pending = document.querySelector('[data-slot="app-switcher"]');
    expect(pending).not.toBeNull();
    expect(pending?.textContent).toContain("Loading app");
    expect(pending?.textContent).not.toContain("Across apps");
    await act(async () =>
      resolveRun({
        id: "new-run",
        title: "Checkout result",
        action: "saved-test",
        status: "ok",
        phase: "completed",
        queuedAt: 1,
        appMapId: "checkout",
        appName: "Checkout",
        identity: { runId: "new-run", appMapId: "checkout" },
        links: { self: "/runs/new-run" },
        steps: [],
        stepEvidence: [],
        evidence: { available: false, frameCount: 0, artifactCount: 0 },
      }),
    );
    await settle();
    expect(document.querySelector('[data-slot="app-switcher"]')?.textContent).toContain("Checkout");
    expect(document.querySelector('nav[aria-label="App navigation"] a')?.getAttribute("href")).toBe(
      "/apps/checkout/map",
    );
    expect(
      document.querySelector('nav[aria-label="Primary"] a[href="/tests?app=checkout"]'),
    ).not.toBeNull();
  });

  it("keeps narrow-screen destinations reachable and preserves the app when switching collections", async () => {
    const history = await renderShell({ initialEntries: ["/tests?app=checkout"] });
    const navigation = document.querySelector('nav[aria-label="Main navigation"]')!;
    expect(navigation.classList.contains("grid-cols-4")).toBe(true);
    expect([...navigation.querySelectorAll("a")].map((link) => link.textContent)).toEqual([
      "Tests",
      "Runs",
      "Devices",
    ]);
    expect(navigation.querySelector('[aria-current="page"]')?.textContent).toBe("Tests");
    expect(navigation.querySelector('button[aria-label="More navigation"]')).not.toBeNull();
    // Plans are groups on Tests now, so there is no separate Plans collection
    // link; the sidebar carries the App into Tests/Runs and its Map.
    expect(document.querySelector('a[href*="/suites"]')).toBeNull();
    const primary = document.querySelector('nav[aria-label="Primary"]')!;
    expect(primary.querySelector('a[aria-current="page"]')?.getAttribute("href")).toBe(
      "/tests?app=checkout",
    );
    expect(document.querySelector('nav[aria-label="App navigation"] a')?.getAttribute("href")).toBe(
      "/apps/checkout/map",
    );
    const runs = [...navigation.querySelectorAll("a")].find((link) => link.textContent === "Runs")!;
    await act(async () => runs.click());
    await settle();
    expect(history.location.pathname).toBe("/runs");
    expect(history.location.search).toContain("app=checkout");
    expect(navigation.querySelector('[aria-current="page"]')?.textContent).toBe("Runs");
  });

  it.each([
    ["Primary", ""],
    ["Main navigation", ""],
    ["Primary", "?app=wrong-app"],
    ["Main navigation", "?app=wrong-app"],
  ])("%s keeps the visible test app when its URL scope is %s", async (label, search) => {
    const history = await renderShell({
      initialEntries: [`/tests/test-1${search}`],
      test: {
        id: "test-1",
        name: "Checkout",
        appMapId: "checkout",
        appName: "Checkout",
        stepCount: 0,
      },
    });
    expect(document.querySelector('[data-slot="app-switcher"]')?.textContent).toContain("Checkout");
    const navigation = document.querySelector(`nav[aria-label="${label}"]`)!;
    const tests = [...navigation.querySelectorAll("a")].find(
      (link) => link.textContent?.trim() === "Tests",
    )!;
    const runs = [...navigation.querySelectorAll("a")].find(
      (link) => link.textContent?.trim() === "Runs",
    )!;
    expect(tests.getAttribute("href")).toBe("/tests?app=checkout");
    expect(runs.getAttribute("href")).toBe("/runs?app=checkout");
    await act(async () => tests.click());
    await settle();
    expect(history.location.pathname).toBe("/tests");
    expect(history.location.search).toBe("?app=checkout");
  });

  it("puts free device control beside tests and runs, and finds sign-ins in Devices", async () => {
    const history = await renderShell({ initialEntries: ["/tests"] });
    const sidebar = document.querySelector('[aria-label="Relay navigation"]')!;
    const labels = [...sidebar.querySelectorAll("a, button")]
      .map((item) => item.textContent?.trim())
      .filter((text) =>
        ["Tests", "Review", "Results", "Runs", "Map", "Accounts", "Devices"].includes(text ?? ""),
      );
    expect(labels).toEqual(["Tests", "Runs", "Devices", "Map"]);
    expect(sidebar.querySelector('a[href="/accounts"]')).toBeNull();
    expect(sidebar.querySelector('a[href="/review"]')).toBeNull();
    expect(sidebar.querySelector('a[href="/sessions"]')).toBeNull();
    expect(sidebar.querySelector('a[href="/changes"]')).toBeNull();
    expect(sidebar.textContent).not.toContain("Changes");

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      );
    });
    await settle();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search commands"]')!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "sign-ins");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    const accountsCommand = [
      ...document.querySelectorAll<HTMLElement>(
        '[role="listbox"][aria-label="Commands"] [role="option"]',
      ),
    ].find((option) => option.textContent?.includes("Devices"));
    expect(accountsCommand).toBeTruthy();
    await act(async () => accountsCommand!.click());
    await settle();
    expect(history.location.pathname).toBe("/devices");
  });

  it("shows running work and links to all runs", async () => {
    const run: ProductRunSummary = {
      id: "run-server",
      title: "Checkout",
      action: "test",
      status: "running",
      phase: "running",
      testName: "Checkout",
      targetName: "Managed Chromium",
      queuedAt: Date.now(),
      identity: { runId: "run-server" },
      links: { self: "/runs/run-server" },
    };
    const history = await renderShell({ runs: [run] });

    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label^="Open activity"]',
    );
    expect(trigger).toBeTruthy();
    // The global badge is live before opening the center, so closed Activity
    // still communicates work that needs attention.
    expect(trigger?.getAttribute("aria-label")).toMatch(/1 running/);
    expect(trigger?.textContent).toBe("1 running");
    await act(async () => trigger?.click());
    await settle();

    expect(document.body.textContent).toContain("Checkout");
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Activity");
    const activityLink = [...document.querySelectorAll<HTMLAnchorElement>("a")].find(
      (link) => link.textContent === "View all runs",
    );
    expect(activityLink).toBeTruthy();
    await act(async () => activityLink?.click());
    await settle();
    expect(history.location.pathname).toBe("/runs");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it.each([false, true])(
    "keeps a draft reopenable and pulses only when execution is running (mixed=%s)",
    async (mixed) => {
      const draft: ProductRecordingState = {
        status: "reviewing",
        targets: [],
        snapshot: {
          schemaVersion: 1,
          kind: "author-test",
          title: "Draft checkout",
          phase: "running",
          stage: "reviewing",
          version: "v1",
          progress: { label: "Review" },
          allowedNextActions: ["inspect", "edit", "replay"],
          problems: [],
          evidenceRefs: [],
          review: {
            actionCount: 1,
            replayRequired: true,
            actions: [
              { id: "step", intent: "Settings", stepCount: 1, captureProof: "relay-controlled" },
            ],
          },
        },
      };
      const run: ProductRunSummary = {
        id: "live-run",
        title: "Live checkout",
        action: "test",
        status: "running",
        phase: "running",
        queuedAt: 1,
        identity: { runId: "live-run" },
        links: { self: "/runs/live-run" },
      };
      const history = await renderShell({ recording: draft, runs: mixed ? [run] : [] });
      const trigger = document.querySelector<HTMLButtonElement>(
        'button[aria-label^="Open activity"]',
      )!;
      expect(trigger?.textContent).toBe(mixed ? "1 running · 1 draft" : "1 draft");
      expect(trigger?.querySelector(".animate-ping") !== null).toBe(mixed);
      await act(async () => trigger.click());
      await settle();
      const dialog = document.querySelector('[role="dialog"]')!;
      expect(dialog.textContent).toContain("Activity");
      expect(dialog.textContent).not.toContain("Running now");
      const draftLink = [...dialog.querySelectorAll<HTMLButtonElement>("button")].find((item) =>
        item.textContent?.includes("Draft checkout"),
      )!;
      expect(draftLink.textContent).toContain("Draft");
      if (mixed) expect(dialog.textContent).toContain("Live checkout");
      await act(async () => draftLink.click());
      await settle();
      expect(history.location.pathname).toBe("/recordings/draft-1/review");
    },
  );

  it("keeps the top bar quiet while nothing is running", async () => {
    await renderShell({});
    expect(document.querySelector('button[aria-label^="Open activity"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Activity");
  });

  it("marks closed Activity unavailable and offers an in-place retry", async () => {
    let reads = 0;
    await renderShell({
      runsUnavailable: true,
      onRunsRead: () => {
        reads += 1;
      },
    });

    const trigger = document.querySelector<HTMLButtonElement>(
      'button[aria-label^="Open activity"]',
    );
    expect(trigger?.getAttribute("aria-label")).toContain("unavailable");
    await act(async () => trigger?.click());
    await settle();

    expect(document.body.textContent).toContain("Couldn’t load activity");
    const retry = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find(
      (button) => button.textContent?.trim() === "Try again",
    );
    expect(retry).toBeTruthy();
    const before = reads;
    await act(async () => retry?.click());
    await settle();
    expect(reads).toBeGreaterThan(before);
    expect(document.body.textContent).toContain("Couldn’t load activity");
  });

  it("opens the command palette with the keyboard, searches, and navigates", async () => {
    const history = await renderShell({});

    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true, cancelable: true }),
      );
    });
    await settle();

    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search commands"]');
    expect(input).toBeTruthy();
    expect(input?.className).toContain("bg-transparent");
    expect(input?.className).not.toContain("border-input");
    expect(input?.getAttribute("role")).toBe("combobox");
    expect(input?.getAttribute("aria-controls")).toBe("command-results");
    expect(input?.getAttribute("aria-autocomplete")).toBe("list");
    expect(input?.getAttribute("aria-expanded")).toBe("true");
    await act(async () => {
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "failed");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    const results = document.querySelector('[role="listbox"][aria-label="Commands"]');
    expect(results?.textContent).toContain("Review failed runs");
    expect(results?.textContent).not.toContain("Open Home");

    await act(async () => {
      const failedRuns = [...document.querySelectorAll("button")].find((button) =>
        button.textContent?.includes("Review failed runs"),
      );
      failedRuns?.click();
    });
    await settle();
    expect(history.location.pathname).toBe("/runs");
    expect(history.location.search).toBe("?view=failed");
  });

  it("opens Fleet from the command palette by searching for workers", async () => {
    const history = await renderShell({});
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      );
    });
    await settle();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search commands"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "workers",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    const fleet = [...document.querySelectorAll<HTMLButtonElement>('[role="listbox"] button')].find(
      (b) => b.textContent?.includes("Fleet"),
    );
    expect(fleet).toBeTruthy();
    await act(async () => fleet!.click());
    await settle();
    expect(history.location.pathname).toBe("/fleet");
  });

  it("searches tests beyond the first thirty catalog entries", async () => {
    const tests = Array.from({ length: 31 }, (_, index): ProductTestSummary => ({
      id: `test-${index + 1}`,
      name: index === 30 ? "Thirty-first checkout" : `Checkout ${index + 1}`,
      appMapId: "app-1",
      appName: "Checkout",
      stepCount: 2,
      status: "ready",
      updatedAt: Date.now() - index,
      href: `/tests/test-${index + 1}`,
    }));
    await renderShell({ tests });
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      );
    });
    await settle();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search commands"]');
    expect(input).toBeTruthy();
    await act(async () => {
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "Thirty-first");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await settle();
    expect(
      document.querySelector('[role="listbox"][aria-label="Commands"]')?.textContent,
    ).toContain("Thirty-first checkout");
  });

  it("reports unavailable test search instead of claiming there are no matches", async () => {
    await renderShell({ testsUnavailable: true });
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      );
    });
    await settle();
    expect(document.body.textContent).toContain("Test search is unavailable");
    expect(document.body.textContent).not.toContain("No matching commands");
    expect(document.body.textContent).toContain("Your tests and test plans");
    expect(document.querySelector('button[type="button"]')?.textContent).not.toBeUndefined();
  });

  it("selects a command with the keyboard", async () => {
    const history = await renderShell({});
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      );
    });
    await settle();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search commands"]');
    expect(input).toBeTruthy();
    await act(async () => {
      if (!input) return;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "Review screenshots");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    await settle();
    expect(history.location.pathname).toBe("/review");
  });
  it("wraps keyboard selection and returns focus when Escape closes the palette", async () => {
    await renderShell({});
    const trigger = document.querySelector<HTMLButtonElement>(
      '[data-slot="command-palette-trigger"]',
    );
    expect(trigger).toBeTruthy();
    trigger!.focus();
    await act(async () => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
      );
    });
    await settle();
    const input = document.querySelector<HTMLInputElement>('input[aria-label="Search commands"]')!;
    const options = [...document.querySelectorAll('[role="option"]')];
    expect(options.length).toBeGreaterThan(1);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
    });
    expect(input.getAttribute("aria-activedescendant")).toBe(options.at(-1)!.id);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]!.id);
    await act(async () => {
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    await settle();
    expect(document.querySelector('input[aria-label="Search commands"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it.each([
    ["Tests", ["/tests", "/runs/run-1"], "/tests", ""],
    [
      "filtered history",
      ["/runs?view=failed&q=checkout", "/runs/run-1"],
      "/runs",
      "?view=failed&q=checkout",
    ],
    ["Test details", ["/tests/test-1", "/runs/run-1"], "/tests/test-1", ""],
    ["fresh deep link", ["/runs/run-1"], "/runs", ""],
  ])("returns from a report through %s with global Back", async (_label, entries, path, search) => {
    const history = await renderShell({ initialEntries: entries as string[] });
    const back = document.querySelector<HTMLButtonElement>('[aria-label="Go back"]');
    expect(back?.disabled).toBe(false);
    await act(async () => back!.click());
    await settle();
    expect(history.location.pathname).toBe(path);
    expect(history.location.search).toBe(search);
  });

  it("the Back link on a run opens the test definition without substituting browser Back", async () => {
    const history = await renderShell({
      initialEntries: ["/tests", "/runs/run-1"],
      test: {
        id: "test-1",
        name: "Checkout",
        appMapId: "checkout",
        appName: "Checkout",
        stepCount: 0,
      },
    });
    const link = [...document.querySelectorAll<HTMLAnchorElement>("main a")].find(
      (item) => item.textContent?.trim() === "Test details",
    );
    expect(link?.getAttribute("href")).toBe("/tests/test-1?view=definition");
    await act(async () => link!.click());
    await settle();
    expect(history.location.pathname).toBe("/tests/test-1");
  });

  it("keeps app map visible without app context and opens its picker in place", async () => {
    const history = await renderShell({});
    const originalPath = history.location.pathname;
    const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="App map"]');
    expect(trigger).not.toBeNull();
    await act(async () => trigger!.click());
    await settle();
    expect(history.location.pathname).toBe(originalPath);
    expect(document.querySelector('[role="menu"]')?.textContent).toContain("Choose an app to map");
    expect(document.querySelector('[role="menu"]')?.textContent).toContain("Add an app");
  });

  it("keeps device choice inside the flows that use it, not the global toolbar", async () => {
    await renderShell({
      devices: [productDevice("ipad", "Design iPad", "ready", "ios")],
    });
    // Free control is an everyday destination; target choice remains local to each flow.
    expect(document.querySelector('nav[aria-label="Primary"] a[href="/devices"]')).not.toBeNull();
    expect(document.querySelector('[aria-label="Setup"] a[href="/devices"]')).toBeNull();
    expect(document.querySelector('[aria-label^="Device or browser"]')).toBeNull();
  });
});
