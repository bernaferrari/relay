import { fixtureAt } from "../fixture-at";
/** @jsxImportSource react */
import type { DesktopRecorder, DesktopEvent } from "@relay/protocol";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { E2EProjectLibrary } from "./e2e-project-library";
import { NewTestDesktop } from "./new-test-desktop";
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const fixture = vi.hoisted(() => ({
  recorder: undefined as DesktopRecorder | undefined,
  list: vi.fn(),
  navigate: vi.fn(),
  open: vi.fn(),
  refresh: vi.fn(),
  source: vi.fn(),
  run: vi.fn(),
  execution: vi.fn(),
  cancel: vi.fn(),
  retryImport: vi.fn(),
  queryClient: undefined as QueryClient | undefined,
}));
vi.mock("../data/e2e-project-service", () => ({ createE2EProjectService: () => fixture }));
vi.mock("@tanstack/react-router", () => ({
  useRouteContext: () => ({
    platform: { desktopRecorder: fixture.recorder },
    queryClient: fixture.queryClient,
  }),
  useNavigate: () => fixture.navigate,
  Link: ({
    children,
    to,
    params,
  }: {
    children: ReactNode;
    to: string;
    params: { runId: string };
  }) => <a href={to.replace("$runId", params.runId)}>{children}</a>,
}));
let root: Root;
afterEach(async () => {
  await act(async () => root?.unmount());
  fixture.recorder = undefined;
  fixture.queryClient?.clear();
  document.body.replaceChildren();
  vi.clearAllMocks();
});
const project = {
  id: "project",
  name: "Accounts",
  path: "/trusted/project",
  configFile: "e2e.config.ts",
  harness: "e2e" as const,
  version: "0.20.0" as const,
  openedAt: 1,
  updatedAt: 1,
  tests: [
    {
      id: "case",
      file: "tests/account.e2e.ts",
      title: "Account settings",
      titlePath: ["Account settings"],
      target: "web",
      agent: "default",
      disposition: "run" as const,
    },
  ],
};
const execution = {
  id: "execution",
  projectId: "project",
  status: "complete",
  startedAt: 1,
  logs: "",
  upstreamStatus: "passed",
  exitCode: 0,
  runIds: ["retained"],
  results: [{ runId: "retained", title: "Account settings · web", status: "succeeded" }],
  availableCaptures: 1,
  pendingReview: 1,
  accepted: 0,
  issues: 0,
};
const button = (text: string) =>
  Array.from(document.querySelectorAll<HTMLButtonElement>("button")).find(
    (item) => item.textContent?.trim() === text,
  )!;
it("requires explicit project trust, displays authoritative source, and opens retained Runs with review pending", async () => {
  fixture.queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  fixture.list.mockResolvedValue({ projects: [], executions: [] });
  fixture.open.mockImplementation(async () => {
    fixture.list.mockResolvedValue({ projects: [project], executions: [] });
    return { project };
  });
  fixture.source.mockResolvedValue({
    file: "tests/account.e2e.ts",
    text: "test('Account settings', originalHelper);",
  });
  fixture.run.mockResolvedValue({ execution });
  fixture.execution.mockResolvedValue({ execution });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <E2EProjectLibrary
          open
          onOpenChange={vi.fn()}
          search=""
          onCount={vi.fn()}
          onProjectClose={vi.fn()}
        />
      </QueryClientProvider>,
    ),
  );
  expect(fixture.open).not.toHaveBeenCalled();
  expect(button("Trust project and open").disabled).toBe(true);
  const input = document.querySelector<HTMLInputElement>("#e2e-project-folder")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      input,
      "/trusted/project",
    );
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Trust project and open").click());
  expect(fixture.open).toHaveBeenCalledOnce();
  await act(async () => button("Source").click());
  expect(document.body.textContent).toContain("test('Account settings', originalHelper);");
  await act(async () =>
    Array.from(document.querySelectorAll<HTMLButtonElement>("button"))
      .filter((item) => item.textContent?.trim() === "Close")
      .at(-1)
      ?.click(),
  );
  await act(async () => button("Run project").click());
  expect(fixture.run).toHaveBeenCalledWith("project", undefined);
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(document.body.textContent).toContain("Evidence imported");
  });
  expect(document.body.textContent).toContain("1 capture produced");
  expect(document.body.textContent).toContain("1 pending review");
  expect(document.querySelector('a[href="/runs/retained"]')?.textContent).toBe(
    "Account settings · web",
  );
});

it("shows the latest verdict separately from import success and lets users inspect an older run", async () => {
  fixture.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const failed = {
    ...execution,
    id: "newer",
    startedAt: 2,
    upstreamStatus: "failed",
    exitCode: 1,
    runIds: ["failed-run"],
    results: [{ runId: "failed-run", title: "Failed account check", status: "failed" }],
  };
  fixture.list.mockResolvedValue({ projects: [project], executions: [failed, execution] });
  fixture.execution.mockImplementation(async (id: string) => ({
    execution: id === failed.id ? failed : execution,
  }));
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const onMatchCount = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <E2EProjectLibrary
          open={false}
          onOpenChange={vi.fn()}
          search="WEB"
          onCount={vi.fn()}
          onMatchCount={onMatchCount}
          initialProjectId={project.id}
          onProjectClose={vi.fn()}
        />
      </QueryClientProvider>,
    ),
  );
  const panel = () => document.querySelector('[aria-label="e2e execution"]')!;
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(panel()?.textContent).toContain("Failed");
  });
  expect(onMatchCount).toHaveBeenLastCalledWith(1);
  expect(panel().textContent).toContain("Evidence imported");
  expect(panel().querySelector('a[href="/runs/failed-run"]')).not.toBeNull();
  const picker = document.querySelector<HTMLSelectElement>(
    'select[aria-label="Choose execution"]',
  )!;
  await act(async () => {
    picker.value = execution.id;
    picker.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(panel().textContent).toContain("Passed");
  expect(panel().querySelector('a[href="/runs/retained"]')).not.toBeNull();
});

it.each([true, false])(
  "routes evidence, source and a single rerun with screenshot capture %s",
  async (capture) => {
    const test = fixtureAt(project.tests, 0);
    const mapped = {
      ...project,
      tests: [
        {
          ...test,
          captureSteps: true,
          mapSteps: [
            {
              key: "account",
              action: "Open account",
              from: "Home",
              to: "Account",
              check: "Name is visible",
            },
          ],
        },
      ],
    };
    const record = (id: string, startedAt: number, failed: boolean) => ({
      ...execution,
      id,
      startedAt,
      upstreamStatus: failed ? "failed" : "passed",
      exitCode: failed ? 1 : 0,
      runIds: [id + "-run"],
      results: [
        {
          runId: id + "-run",
          caseId: test.id,
          title: test.title,
          status: failed ? "failed" : "succeeded",
          stepsKind: "named",
          steps: [
            {
              label: failed ? "Open account" : "Open previous profile",
              status: failed ? "failed" : "passed",
              durationMs: failed ? 419 : 81,
            },
          ],
        },
      ],
    });
    const older = record("older", 1, false);
    const latest = record("latest", 2, true);
    const rerun = {
      ...execution,
      id: "rerun",
      selectedCaseId: test.id,
      startedAt: 3,
      status: "running",
      upstreamStatus: undefined,
      runIds: [],
      results: [],
    };
    fixture.list.mockResolvedValue({
      projects: [mapped],
      executions: [older, latest].map((entry) => ({ ...entry, results: undefined })),
    });
    fixture.execution.mockImplementation(async (id: string) => ({
      execution: id === rerun.id ? rerun : id === older.id ? older : latest,
    }));
    fixture.run.mockResolvedValue({ execution: rerun });
    fixture.source.mockResolvedValue({ file: test.file, text: "verifyAccountName();" });
    fixture.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root.render(
        <QueryClientProvider client={fixture.queryClient!}>
          <E2EProjectLibrary
            open={false}
            onOpenChange={vi.fn()}
            search=""
            onCount={vi.fn()}
            initialProjectId={project.id}
            onProjectClose={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    const canvas = () => document.querySelector('[aria-label="Test map canvas"]');
    const picker = () =>
      document.querySelector<HTMLSelectElement>('[aria-label="Execution on map"]');
    await vi.waitFor(
      async () => {
        await act(async () => {});
        expect(button("Test map")).toBeDefined();
      },
      { timeout: 3000 },
    );
    await act(async () => button("Test map").click());
    // Let the lazy map module load before polling its execution picker.
    await act(async () => vi.dynamicImportSettled());
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(picker()?.value).toBe(latest.id);
      expect(canvas()?.querySelector('[aria-label="Account settings · Failed"]')).toBeTruthy();
    });
    await act(async () => button("Paths").click());
    expect(canvas()?.querySelector('[aria-label="Open account · Failed"]')?.textContent).toContain(
      "419 ms",
    );
    await act(async () => {
      const select = picker()!;
      select.value = older.id;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(picker()?.value).toBe(older.id);
      expect(canvas()?.querySelector('[aria-label="Account settings · Passed"]')).toBeTruthy();
    });
    expect(fixture.execution).toHaveBeenCalledWith(older.id);
    await act(async () =>
      canvas()!
        .querySelector<HTMLButtonElement>('[aria-label="Account settings · Passed"]')!
        .click(),
    );
    const panel = document.querySelector('[aria-label="Test panel"]')!;
    expect(panel.textContent).toContain("Open previous profile");
    expect(panel.textContent).toContain("81 ms");
    expect(panel.textContent).not.toContain("Open account");
    expect(panel.querySelector('a[href="/runs/older-run"]')).not.toBeNull();
    expect(panel.querySelector('a[href="/runs/latest-run"]')).toBeNull();
    await act(async () => button("Source").click());
    expect(fixture.source).toHaveBeenCalledWith(project.id, test.file);
    await vi.waitFor(() => expect(document.body.textContent).toContain("verifyAccountName();"));
    expect(fixture.run).not.toHaveBeenCalled();
    await act(async () => button("Close").click());
    await act(async () => button(capture ? "Run with screenshots" : "Run test").click());
    if (capture) expect(fixture.run).toHaveBeenCalledExactlyOnceWith(project.id, test.id, true);
    else expect(fixture.run).toHaveBeenCalledExactlyOnceWith(project.id, test.id);
    await vi.waitFor(async () => {
      await act(async () => {});
      expect(canvas()?.querySelector('[aria-label="Account settings · Running"]')).toBeTruthy();
    });
  },
);

it("creates a native project from valid desktop inputs, preserving separate import consent", async () => {
  fixture.queryClient = new QueryClient();
  fixture.open.mockResolvedValue({ project });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const busy = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <NewTestDesktop onBusy={busy} />
      </QueryClientProvider>,
    ),
  );
  const fill = async (id: string, value: string) => {
    const input = document.getElementById(id)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  expect(button("Create test").disabled).toBe(true);
  await fill("desktop-app", "com.apple.calculator");
  await fill("desktop-label", "7");
  await fill("desktop-folder", "/test/new-project");
  await act(async () => button("Import code tests").click());
  expect(button("Trust project and open").disabled).toBe(true);
  expect(fixture.open).not.toHaveBeenCalled();
  await act(async () => button("Create a Mac test").click());
  await act(async () => button("Create test").click());
  expect(fixture.open).toHaveBeenCalledWith("/test/new-project", {
    app: "com.apple.calculator",
    role: "button",
    label: "7",
  });
  expect(busy).toHaveBeenLastCalledWith(false);
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: "/tests",
    search: { e2eProject: project.id },
  });
  expect(fixture.run).not.toHaveBeenCalled();
});

it("reviews input gaps, requires consent for points, previews both formats and saves without running", async () => {
  let send: (event: DesktopEvent) => void = () => {};
  const off = vi.fn();
  const start = vi.fn(async () => send({ kind: "recording" }));
  const stop = vi.fn(async () => send({ kind: "stopped" }));
  fixture.recorder = {
    choosePath: async (kind) => (kind === "app" ? "com.apple.calculator" : "/new"),
    start,
    stop,
    subscribe: (listener) => {
      send = listener;
      return off;
    },
  };
  fixture.queryClient = new QueryClient();
  fixture.open.mockResolvedValue({ project });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const busy = vi.fn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <NewTestDesktop onBusy={busy} />
      </QueryClientProvider>,
    ),
  );
  const fill = async (selector: string, value: string) => {
    const input = host.querySelector(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  expect(button("Record").disabled).toBe(true);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Choose app"]')!.click(),
  );
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Choose parent folder"]')!.click(),
  );
  expect(host.querySelector<HTMLInputElement>("#desktop-folder")?.value).toBe("/new/desktop-tests");
  await fill("#desktop-label", "7");
  await fill("#desktop-folder", "/new/project");
  await act(async () => button("Record").click());
  expect(start).toHaveBeenCalledWith("com.apple.calculator");
  expect(busy).toHaveBeenLastCalledWith(true);
  expect(button("Import code tests").disabled).toBe(true);
  const target = { by: "point" as const, x: 12, y: 18, width: 350, height: 700 };
  await act(async () => {
    send({ kind: "step", step: { kind: "click", target } });
    send({ kind: "step", step: { kind: "input", text: "" } });
    send({ kind: "step", step: { kind: "gap" } });
    send({ kind: "paused" });
  });
  expect(host.textContent).toContain("Paused");
  await act(async () => button("Stop recording").click());
  expect(busy).toHaveBeenLastCalledWith(false);
  expect(button("Save recording").disabled).toBe(true);
  await act(async () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Remove step 3"]')!.click(),
  );
  expect(
    host.querySelector('[aria-label="Step 2 example text"]')?.getAttribute("aria-invalid"),
  ).toBe("true");
  await fill('[aria-label="Step 2 example text"]', "draft");
  expect(button("Save recording").disabled).toBe(true);
  const consent = host.querySelector<HTMLInputElement>("input[type=checkbox]")!;
  await act(async () => consent.click());
  expect(button("Save recording").disabled).toBe(false);
  await fill('[aria-label="Step 2 example text"]', "example");
  expect(consent.checked).toBe(false);
  expect(button("Save recording").disabled).toBe(true);
  expect(host.querySelector("#desktop-save-hint")?.textContent).toContain("Review physical input");
  await act(async () => consent.click());
  expect(host.querySelector("#desktop-save-hint")).toBeNull();
  expect(host.querySelector("pre")?.textContent).toContain("pointer.click");
  await act(async () => button("CUA").click());
  expect(host.querySelector("pre")?.textContent).toContain("await cua.getApp");
  await act(async () => button("Save recording").click());
  expect(fixture.open).toHaveBeenCalledWith("/new/project", {
    app: "com.apple.calculator",
    label: "7",
    role: "button",
    physicalInput: true,
    steps: [
      { kind: "click", target },
      { kind: "input", text: "example" },
    ],
  });
  expect(fixture.run).not.toHaveBeenCalled();
  await act(async () => button("Record more").click());
  await act(async () => root.unmount());
  expect(stop).toHaveBeenCalledTimes(2);
  expect(off).toHaveBeenCalledTimes(1);
});

it("reviews a browser handoff, reorders checks and adds a named E2E test to a trusted suite", async () => {
  let send: (event: DesktopEvent) => void = () => {};
  fixture.recorder = {
    choosePath: async (kind) => (kind === "app" ? "/Applications/Example.app" : "/suite"),
    start: async () => send({ kind: "recording", chromium: true }),
    stop: async () => send({ kind: "stopped" }),
    subscribe: (listener) => {
      send = listener;
      return () => {};
    },
  };
  fixture.queryClient = new QueryClient();
  fixture.open.mockResolvedValue({ project });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <NewTestDesktop onBusy={vi.fn()} />
      </QueryClientProvider>,
    ),
  );
  const fill = async (selector: string, value: string) => {
    const input = host.querySelector(selector)!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  const clickLabel = async (label: string) =>
    act(async () => host.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!.click());
  const click = async (label: string) => act(async () => button(label).click());
  await clickLabel("Choose app");
  await fill("#desktop-label", "Saved");
  await fill("#desktop-folder", "/new");
  await click("Record");
  const login = { kind: "click" as const, target: { by: "button" as const, label: "Log in" } };
  const save = { kind: "click" as const, target: { by: "button" as const, label: "Save" } };
  await act(async () => {
    send({ kind: "step", step: login });
    send({ kind: "step", step: { kind: "gap" } });
    send({ kind: "step", step: save });
  });
  await click("Stop recording");
  expect(button("Save recording").disabled).toBe(true);
  expect(host.querySelector<HTMLInputElement>("input[type=checkbox]")!.checked).toBe(true);
  await click("Replace with check");
  await fill("#desktop-label-1", "Workspace");
  await fill('ol [placeholder="Group name"]', "Home");
  await fill('details [placeholder="Group name"]', "Document");
  await fill("#desktop-title", "Save a draft");
  expect(button("CUA")).toBeUndefined();
  expect(host.querySelector("pre")?.textContent).toContain("300000");
  await click("Add check after");
  expect(button("Save recording").disabled).toBe(true);
  await fill("#desktop-label-2", "Success");
  await clickLabel("Move step 3 down");
  await clickLabel("Move step 4 up");
  await clickLabel("Move step 3 down");
  await click("Clear steps");
  await click("Cancel");
  await click("Add to project");
  expect(host.textContent).toContain("same app and profile");
  expect(host.textContent).not.toContain("already allows physical input");
  expect(host.querySelector<HTMLInputElement>("#desktop-folder")!.value).toBe("");
  expect(button("Trust and add test").disabled).toBe(true);
  await clickLabel("Choose project folder");
  await click("New project");
  expect(host.querySelector<HTMLInputElement>("#desktop-folder")!.value).toBe("/new");
  await click("Add to project");
  await act(async () => {
    host
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(fixture.open).not.toHaveBeenCalled();
  await act(async () => {
    Array.from(host.querySelectorAll("label"))
      .find((item) => item.textContent?.includes("Record another test"))!
      .querySelector("input")!
      .click();
  });
  await click("Trust and add test");
  expect(fixture.open).toHaveBeenCalledWith("/suite", {
    app: "/Applications/Example.app",
    isolatedProfile: true,
    append: true,
    title: "Save a draft",
    role: "button",
    label: "Saved",
    scope: "Document",
    steps: [
      login,
      { kind: "check", role: "text", label: "Workspace", scope: "Home", timeoutMs: 300000 },
      save,
      { kind: "check", role: "text", label: "Success" },
    ],
  });
  expect(fixture.run).not.toHaveBeenCalled();
  expect(fixture.navigate).not.toHaveBeenCalled();
  expect(host.querySelector<HTMLInputElement>("#desktop-folder")!.value).toBe("/suite");
  expect(host.querySelector<HTMLInputElement>("#desktop-app")!.value).toBe(
    "/Applications/Example.app",
  );
  expect(host.querySelector<HTMLInputElement>("#desktop-label")!.value).toBe("");
  expect(host.querySelector<HTMLInputElement>("#desktop-title")!.value).toBe("");
  expect(host.querySelector("ol")).toBeNull();
  await click("View project");
  expect(fixture.navigate).toHaveBeenCalledWith({
    to: "/tests",
    search: { e2eProject: "project" },
  });
});

it("browses an 800-case project and locates a failure without rendering the entire run", async () => {
  const large = {
    ...project,
    tests: Array.from({ length: 800 }, (_, i) => ({
      ...fixtureAt(project.tests, 0),
      id: "case-" + i,
      title: "Scenario " + i,
      titlePath: ["Scenario " + i],
    })),
  };
  const runIds = large.tests.map((t) => "run-" + t.id);
  const fullRun = {
    ...execution,
    runIds,
    upstreamStatus: "failed",
    results: large.tests.map((test, i) => ({
      runId: "run-" + test.id,
      caseId: test.id,
      title: test.title,
      status: i === 798 ? "failed" : "succeeded",
    })),
  };
  fixture.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  fixture.list.mockResolvedValue({ projects: [large], executions: [fullRun] });
  fixture.execution.mockResolvedValue({ execution: fullRun });
  fixture.run.mockResolvedValue({ execution });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <E2EProjectLibrary
          open={false}
          onOpenChange={vi.fn()}
          search=""
          onCount={vi.fn()}
          initialProjectId={project.id}
          onProjectClose={vi.fn()}
        />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(button("Needs attention (1)")).toBeDefined();
    },
    { timeout: 3000 },
  );
  const tests = document.querySelector('[aria-label="Project test cases"]')!;
  const results = document.querySelector('[aria-label="Project results"]')!;
  expect(tests.querySelectorAll("li").length).toBeLessThan(20);
  expect(results.querySelectorAll("a").length).toBeLessThan(20);
  const outcomes = tests.querySelector<HTMLSelectElement>(
    'select[aria-label="Filter by latest result"]',
  )!;
  expect(outcomes.textContent).toContain("Failed (1)");
  const choose = async (value: string) =>
    act(async () => {
      outcomes.value = value;
      outcomes.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await choose("failed");
  expect(tests.querySelectorAll("li")).toHaveLength(1);
  expect(tests.querySelector("a")?.getAttribute("href")).toBe("/runs/run-case-798");
  await choose("");
  await act(async () => button("Needs attention (1)").click());
  expect(results.querySelectorAll("a")).toHaveLength(1);
  expect(results.querySelector("a")?.getAttribute("href")).toBe("/runs/run-case-798");
  await act(async () =>
    tests.querySelector<HTMLButtonElement>('[aria-label="Next test cases"]')!.click(),
  );
  expect(tests.textContent).toContain("Scenario 12");
  const search = tests.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search,
      "Scenario 799",
    );
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(tests.querySelectorAll("li")).toHaveLength(1);
  expect(fixture.run).not.toHaveBeenCalled();
  await act(async () => button("Run").click());
  expect(fixture.run).toHaveBeenCalledWith(project.id, "case-799");
});

it("keeps latest case results across partial runs, historical selections, and duplicate titles", async () => {
  const tests = Array.from({ length: 800 }, (_, i) => ({
    ...fixtureAt(project.tests, 0),
    id: "test-" + i,
    title: "Confirm",
    titlePath: ["Flow " + Math.floor(i / 2), "Confirm"],
    target: i % 2 ? "macOS" : "web",
  }));
  const recent = {
    ...execution,
    id: "latest",
    startedAt: 3,
    selectedCaseId: fixtureAt(tests, 0).id,
    runIds: ["new-pass"],
    results: [
      { runId: "new-pass", title: "Confirm", status: "succeeded", caseId: fixtureAt(tests, 0).id },
    ],
  };
  const older = {
    ...execution,
    id: "older",
    startedAt: 1,
    upstreamStatus: "failed",
    runIds: ["old", "failed", "flaky", "unknown"],
    results: [
      { runId: "old", title: "Confirm", caseId: fixtureAt(tests, 0).id, status: "failed" },
      { runId: "failed", title: "Confirm", caseId: fixtureAt(tests, 1).id, status: "failed" },
      {
        runId: "flaky",
        title: "Confirm",
        caseId: fixtureAt(tests, 2).id,
        status: "succeeded",
        upstreamStatus: "flaky",
      },
      { runId: "unknown", title: "Confirm", status: "failed" },
    ],
  };
  // Deliberately unordered. The index omits overlapping cases and retained titles.
  fixture.list.mockResolvedValue({
    projects: [{ ...project, tests }],
    executions: [
      { ...older, results: undefined, latestCases: older.results.slice(1, 3) },
      { ...recent, results: undefined, latestCases: recent.results },
    ],
  });
  fixture.execution.mockImplementation(async (id: string) => ({
    execution: id === "latest" ? recent : older,
  }));
  fixture.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <E2EProjectLibrary
          open={false}
          onOpenChange={vi.fn()}
          search=""
          onCount={vi.fn()}
          initialProjectId={project.id}
          onProjectClose={vi.fn()}
        />
      </QueryClientProvider>,
    ),
  );
  await vi.waitFor(
    async () => {
      await act(async () => {});
      expect(
        document.querySelector('[aria-label="e2e execution"] a[href="/runs/new-pass"]'),
      ).not.toBeNull();
    },
    { timeout: 4000 },
  );
  const cases = document.querySelector('[aria-label="Project test cases"]')!;
  const filter = cases.querySelector("select")!;
  expect(filter.textContent).toContain("Failed (1)");
  expect(filter.textContent).toContain("Flaky (1)");
  expect(filter.textContent).toContain("Passed (1)");
  expect(filter.textContent).toContain("No result (797)");
  const summary = document.querySelector('[aria-label="Open run history for Accounts"]')!;
  expect(summary.querySelector('[data-state="passed"]')?.textContent).toBe("1 test passed");
  const timeline = summary.querySelector("[role=img]")!;
  expect(timeline.getAttribute("aria-label")).toContain("Failed, 1 test passed");
  expect(timeline.lastElementChild?.classList.contains("bg-success")).toBe(true);
  const history = document.querySelector<HTMLSelectElement>(
    'select[aria-label="Choose execution"]',
  )!;
  const select = async (element: HTMLSelectElement, value: string) =>
    act(async () => {
      element.value = value;
      element.dispatchEvent(new Event("change", { bubbles: true }));
    });
  await select(history, "older");
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(
      document.querySelector('[aria-label="e2e execution"] a[href="/runs/old"]'),
    ).not.toBeNull();
  });
  expect(cases.querySelector('a[href="/runs/new-pass"]')).not.toBeNull();
  expect(cases.querySelector('a[href="/runs/old"]')).toBeNull();
  await select(filter, "flaky");
  expect(cases.querySelectorAll("li")).toHaveLength(1);
  expect(cases.querySelector("a")?.getAttribute("href")).toBe("/runs/flaky");
  await select(filter, "failed");
  expect(cases.querySelectorAll("li")).toHaveLength(1);
  expect(cases.querySelector("li")?.textContent).toContain("macOS");
  expect(fixture.run).not.toHaveBeenCalled();
  await act(async () => button("Run").click());
  expect(fixture.run).toHaveBeenCalledWith(project.id, "test-1");
});

it("previews recorded paths and requires desktop confirmation after a browser approval", async () => {
  let send!: (event: DesktopEvent) => void;
  fixture.recorder = {
    choosePath: async () => "/Applications/Example.app",
    start: async () => send({ kind: "recording" }),
    stop: async () => send({ kind: "stopped" }),
    subscribe(listener) {
      send = listener;
      return () => {};
    },
  };
  fixture.queryClient = new QueryClient();
  fixture.open.mockResolvedValue({ project });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <NewTestDesktop onBusy={vi.fn()} />
      </QueryClientProvider>,
    ),
  );
  async function fill(selector: string, value: string) {
    await act(async () => {
      const input = host.querySelector<HTMLInputElement>(selector)!;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  const click = async (label: string) => act(async () => button(label).click());
  const element = async (selector: string) =>
    act(async () => host.querySelector<HTMLElement>(selector)!.click());
  await element('[aria-label="Choose app"]');
  await fill("#desktop-label", "Ready");
  await fill("#desktop-folder", "/new");
  await click("Record");
  const path = [
    { x: 15, y: 18 },
    { x: 60, y: 10 },
    { x: 100, y: 39 },
  ];
  await act(async () => {
    send({ kind: "step", step: { kind: "drag", width: 250, height: 140, path } });
    send({ kind: "step", step: { kind: "gap" } });
    send({ kind: "step", step: { kind: "press", key: "Enter" } });
  });
  await click("Stop recording");
  await click("Use browser sign-in");
  const origin = '[aria-label="Step 2 Sign-in origin"]';
  for (const link of [
    "https://login.example.test/approve?code=private",
    "https://login.example.test/private",
    "https://user:private@login.example.test",
    "https://login.example.test#private",
  ]) {
    await fill(origin, link);
    expect(host.querySelector<HTMLInputElement>(origin)?.value).toBe("");
    expect(host.querySelector("ol")?.innerHTML).not.toContain("private");
  }
  expect(host.textContent).toContain("Enter only the HTTPS origin");
  await fill(origin, "https://login.example.test/");
  await act(async () => {
    const field = host.querySelector<HTMLInputElement>(origin)!;
    field.focus();
    field.blur();
  });
  expect(host.querySelector<HTMLInputElement>(origin)?.value).toBe("https://login.example.test");
  for (const field of ["Approval button", "Browser confirmation"]) {
    const selector = '[aria-label="Step 2 ' + field + '"]';
    await fill(selector, "https://login.example.test/approve?code=secret");
    expect(host.querySelector<HTMLInputElement>(selector)?.value).toBe("");
  }
  expect(host.querySelector('[aria-label="Wait for sign-in link"]')?.textContent).toContain(
    "1 minute",
  );
  await fill('[aria-label="Step 2 Approval button"]', "Continue as QA");
  await click("Done");
  expect(document.activeElement?.getAttribute("aria-label")).toContain(
    "Edit step 2, Browser sign-in",
  );
  await click("Review step");
  await vi.waitFor(() =>
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Step 2 Browser confirmation"),
  );
  await fill('[aria-label="Step 2 Browser confirmation"]', "Return to app");
  expect(button("Save recording").disabled).toBe(true);
  expect(host.textContent).toContain("1 step needs review");
  expect(host.textContent).toContain("Add a visible desktop check immediately after sign-in.");
  await click("Review step");
  await vi.waitFor(() => expect(document.activeElement).toBe(button("Add check after")));
  await click("Add check after");
  await fill("#desktop-label-2", "QA workspace");
  await element('[aria-label^="Edit step 1, Drag"]');
  expect(host.querySelector("polyline")?.getAttribute("points")).toBe("15,18 60,10 100,39");
  expect(button("Save recording").disabled).toBe(true);
  await element('input[type="checkbox"]');
  expect(button("CUA")).toBeUndefined();
  const preview = host.querySelector("pre")!.textContent!;
  expect(preview).toContain("pointer.drag");
  expect(preview).toContain("await approveDesktopSignIn(");
  expect(preview.indexOf("QA workspace")).toBeLessThan(preview.indexOf("desktop.keyboard.press"));
  expect(button("Save recording").disabled).toBe(false);
  await element('details input[type="checkbox"]');
  expect(host.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(false);
  expect(button("Save recording").disabled).toBe(true);
  await click("Add to project");
  expect(host.textContent).toContain("already allows physical input");
  expect(fixture.run).not.toHaveBeenCalled();
});

it("previews a project's latest cases and opens run history without starting a test", async () => {
  fixture.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const saved = { ...execution, results: [{ ...execution.results[0], caseId: "case" }] };
  fixture.list.mockResolvedValue({ projects: [project], executions: [saved] });
  fixture.execution.mockResolvedValue({ execution: saved });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={fixture.queryClient!}>
        <E2EProjectLibrary
          open={false}
          onOpenChange={vi.fn()}
          search=""
          onCount={vi.fn()}
          onProjectClose={vi.fn()}
        />
      </QueryClientProvider>,
    ),
  );
  const overview = () => document.querySelector('[aria-label="e2e projects"]');
  await vi.waitFor(async () => {
    await act(async () => {});
    expect(overview()?.textContent).toContain("Account settings");
  });
  expect(overview()?.querySelector('button[aria-label="Open test map for Accounts"]')).toBeTruthy();
  expect(overview()?.querySelector("[role=img]")?.getAttribute("aria-label")).toContain("Passed");
  await act(async () =>
    overview()!
      .querySelector<HTMLButtonElement>('[aria-label="Open run history for Accounts"]')!
      .click(),
  );
  const view = () =>
    document.querySelectorAll<HTMLButtonElement>('[aria-label="Project view"] button');
  expect(fixtureAt(view(), 1).getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector('[aria-label="e2e execution"]')?.closest("[hidden]")).toBeNull();
  await act(async () => fixtureAt(view(), 0).click());
  expect(document.querySelector('[aria-label="e2e execution"]')?.closest("[hidden]")).toBeTruthy();
  expect(fixture.run).not.toHaveBeenCalled();
});

it.each([
  { selectedCaseId: undefined, compact: false },
  { selectedCaseId: "missing", compact: false },
  { selectedCaseId: "missing", compact: true },
])(
  "keeps an amber partial result when the requested scope lacks evidence ($selectedCaseId, compact $compact)",
  async ({ selectedCaseId, compact }) => {
    fixture.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const extra = {
      ...fixtureAt(project.tests, 0),
      id: "missing",
      title: "Preferences",
      titlePath: ["Preferences"],
    };
    const results = [{ ...execution.results[0], caseId: "case" }];
    fixture.list.mockResolvedValue({
      projects: [{ ...project, tests: [...project.tests, extra] }],
      executions: [
        {
          ...execution,
          selectedCaseId,
          results: compact ? undefined : results,
          latestCases: results,
        },
      ],
    });
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () =>
      root.render(
        <QueryClientProvider client={fixture.queryClient!}>
          <E2EProjectLibrary
            open={false}
            onOpenChange={vi.fn()}
            search=""
            onCount={vi.fn()}
            onProjectClose={vi.fn()}
          />
        </QueryClientProvider>,
      ),
    );
    await vi.waitFor(async () => {
      await act(async () => {});
      const summary = document.querySelector('[aria-label="Open run history for Accounts"]');
      expect(summary?.querySelector('[data-state="review"]')?.textContent).toBe("Partial run");
      expect(summary?.querySelector("[role=img] span")?.classList.contains("bg-warning")).toBe(
        true,
      );
    });
  },
);
