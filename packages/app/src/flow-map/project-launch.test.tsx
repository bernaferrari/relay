import { fixtureAt } from "../fixture-at";
/** @jsxImportSource react */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { E2EProjectLibrary } from "../routes/e2e-project-library";
import type { E2EProject } from "@relay/protocol";

const platform = vi.hoisted(() => ({
  invoke: vi.fn(),
  queryClient: undefined as QueryClient | undefined,
}));
vi.mock("../data/product-client", () => ({
  productClientForPlatform: async () => ({ client: { invoke: platform.invoke } }),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouteContext: () => ({ platform, queryClient: platform.queryClient }),
  useNavigate: () => vi.fn(),
  Link: () => null,
}));

let root: Root;
afterEach(async () => {
  await act(async () => root?.unmount());
  platform.queryClient?.clear();
  document.body.replaceChildren();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

const test = {
  id: "editor",
  file: "editor.e2e.ts",
  title: "Edit document",
  titlePath: ["Edit document"],
  agent: "default",
  target: "mac",
  disposition: "run",
  background: true,
  captureSteps: true,
} satisfies E2EProject["tests"][number];
const trigger = () =>
  document.querySelector<HTMLButtonElement>('[aria-label="Project run options"]');
const menu = () => Array.from(document.querySelectorAll<HTMLElement>('[role="menuitem"]'));
const calls = () => platform.invoke.mock.calls.filter(([op]) => op === "e2e.project.run");

async function mount(tests: E2EProject["tests"]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const project: E2EProject = {
    id: "project",
    name: "Editor",
    path: "/project",
    configFile: "e2e.config.ts",
    harness: "e2e",
    version: "0.25.0",
    openedAt: 1,
    updatedAt: 1,
    tests,
  };
  platform.queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  platform.queryClient.setQueryData(["e2e-projects"], { projects: [project], executions: [] });
  platform.invoke.mockImplementation(async (id: string) => {
    if (id === "e2e.project.list") return { projects: [project], executions: [] };
    if (id === "e2e.project.run" || id === "e2e.execution.get")
      return {
        execution: {
          id: "run",
          projectId: project.id,
          status: "complete",
          startedAt: 1,
          runIds: [],
          logs: "",
          upstreamStatus: "passed",
        },
      };
    throw Error("Unexpected call " + id);
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <QueryClientProvider client={platform.queryClient!}>
        <E2EProjectLibrary
          open={false}
          search=""
          onOpenChange={vi.fn()}
          onCount={vi.fn()}
          initialProjectId={project.id}
          onProjectClose={vi.fn()}
        />
      </QueryClientProvider>,
    ),
  );
  expect(document.body.textContent).toContain("Run project");
}

it.each([
  ["Run in background", { background: true }],
  ["Run project with step screenshots", { captureSteps: true }],
  ["Run project", {}],
] as const)(
  "sends only the explicit launch choice through the product client for %s",
  async (label, flags) => {
    await mount([
      test,
      {
        ...test,
        id: "skipped",
        disposition: "skip",
        background: undefined,
        captureSteps: undefined,
      },
    ]);
    if (label === "Run project") {
      const standard = Array.from(document.querySelectorAll("button")).find(
        (b) => b.textContent === "Run project",
      )!;
      await act(async () => standard.click());
    } else {
      await act(async () => trigger()!.click());
      expect(document.body.textContent).toContain("agent-desktop");
      expect(document.body.textContent).toContain("unlocked");
      expect(document.body.textContent).toContain("private content");
      expect(document.body.textContent).toContain("checks and timings only");
      expect(document.body.textContent).toContain("stale images");
      expect(menu().map((item) => item.textContent)).toEqual([
        "Run project with step screenshots",
        "Run in background",
      ]);
      expect(calls()).toEqual([]);
      await act(async () =>
        menu()
          .find((item) => item.textContent === label)!
          .click(),
      );
    }
    expect(calls()).toEqual([["e2e.project.run", { projectId: "project", ...flags }]]);
  },
);

it("offers only background mode when screenshots are not shared", async () => {
  await mount([test, { ...test, id: "other", captureSteps: undefined }]);
  await act(async () => trigger()!.click());
  expect(menu().map((item) => item.textContent)).toEqual(["Run in background"]);
  expect(calls()).toEqual([]);
});

it("keeps the standard launch when eligible cases can only run in a serial group", async () => {
  await mount([
    { ...test, serialId: "group" },
    { ...test, id: "other", serialId: "group", captureSteps: undefined, background: undefined },
  ]);
  expect(trigger()).toBeNull();
  expect(calls()).toEqual([]);
});

it("requires a named eligible case for background runs in a mixed project", async () => {
  await mount([
    test,
    { ...test, id: "alt", agent: "secondary" },
    { ...test, id: "foreground", titlePath: ["Open menu"], background: undefined },
    { ...test, id: "skipped", titlePath: ["Skipped"], disposition: "skip" },
    { ...test, id: "first", titlePath: ["Start"], serialId: "sequence" },
    { ...test, id: "second", titlePath: ["Finish"], serialId: "sequence" },
  ]);
  await act(async () => trigger()!.click());
  expect(menu().map((item) => item.textContent)).toEqual([
    "Run project with step screenshots",
    "Run one test in background",
  ]);
  await act(async () =>
    menu()
      .find((item) => item.textContent === "Run one test in background")!
      .click(),
  );
  expect(calls()).toEqual([]);
  const options = Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-slot="dropdown-menu-sub-content"] [role="menuitem"]',
    ),
  );
  expect(options.map((item) => item.textContent)).toEqual([
    "Edit documentmac",
    "Edit documentmac · secondary",
  ]);
  await act(async () => fixtureAt(options, 1).click());
  expect(calls()).toEqual([
    ["e2e.project.run", { projectId: "project", testId: "alt", background: true }],
  ]);
});
