/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { afterEach, expect, it, vi } from "vitest";
import { fleetSnapshotSchema, type FleetSnapshot, type FleetStatus } from "@relay/protocol";
import { parseSuite } from "@relay/protocol/desktop-suite";
import { createFleetService, type FleetService } from "../data/fleet-service";
import { testProgress } from "./fleet-summary";
import type { FleetJob } from "@relay/protocol/fleet";
import { FleetPage } from "./fleet-page";

vi.mock("../data/fleet-service", () => ({ createFleetService: vi.fn() }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root;
let client: QueryClient;
afterEach(async () => {
  await act(async () => root?.unmount());
  client?.clear();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const now = Date.UTC(2026, 11, 27, 15, 8);
const recoveryId = "6c85409e-f05d-4b24-a8bc-a67df76e8f50";
const incidentId = "c".repeat(64);

function sample(): FleetSnapshot {
  const worker = {
    targets: ["macOS"],
    online: true,
    seenAt: now - 3000,
    draining: false,
    controlRevision: 7,
  };
  const run = { target: "macOS", createdAt: now - 60000, deadline: now + 100000 };
  return fleetSnapshotSchema.parse({
    now,
    workers: [
      { ...worker, id: "mac-west" },
      { ...worker, id: "mac-mini", resources: ["phone-east"] },
      {
        ...worker,
        id: "mac-east",
        online: false,
        quarantined: true,
        resources: ["phone-east"],
        jobId: "nightly",
        index: 2,
        recoveryId,
      },
      { ...worker, id: "mac-old", mismatch: true },
      { ...worker, id: "mac-north", draining: true },
    ],
    jobs: [
      {
        ...run,
        id: "current",
        status: "queued",
        digest: "a".repeat(64),
        tests: 800,
        schedule: { name: "smoke", start: now - 60000 },
        shards: [
          { index: 1, state: "passed", tests: 20, updatedAt: now - 3500, worker: "mac-west" },
          { index: 2, state: "queued", tests: 780, updatedAt: now - 3000 },
        ],
      },
      {
        ...run,
        id: "nightly",
        status: "blocked",
        digest: "b".repeat(64),
        tests: 2,
        shards: [
          { index: 1, state: "passed", tests: 1, updatedAt: now - 3000 },
          {
            index: 2,
            state: "blocked",
            tests: 1,
            updatedAt: now - 7000,
            worker: "mac-east",
            reason: "Check the device before releasing it.",
          },
        ],
      },
    ],
    incidents: [
      {
        id: "d".repeat(64),
        kind: "selector",
        target: "macOS",
        state: "passing",
        owner: "login-team",
        firstJob: "earlier",
        lastJob: "clean",
        occurrences: 1,
        affected: 1,
        possibleFlake: true,
        updatedAt: now - 1000,
      },
      {
        id: incidentId,
        kind: "assertion",
        target: "macOS",
        state: "open",
        firstJob: "initial",
        lastJob: "nightly",
        occurrences: 3,
        affected: 2,
        possibleFlake: false,
        updatedAt: now - 4000,
        triage: {
          priority: "high",
          category: "regression",
          summary: "The same checks passed on the previous build.",
          nextAction: "Compare both builds at the failing assertion.",
          recurrences: 1,
          affectedNow: 1,
          baselineJob: "baseline",
          evidence: {
            jobId: "nightly",
            shard: 2,
            worker: "mac-east",
            step: 3,
            line: 21,
            caseHash: "e".repeat(64),
          },
        },
      },
    ],
  });
}

function findButton(label: string, scope: ParentNode = document) {
  return Array.from(scope.querySelectorAll("button")).find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent?.trim()) === label,
  );
}
function button(label: string, scope: ParentNode = document) {
  const result = findButton(label, scope);
  if (!result) throw Error("Missing button " + label);
  return result;
}
function element<T extends HTMLElement = HTMLElement>(
  selector: string,
  scope: ParentNode = document,
) {
  const match = scope.querySelector<T>(selector);
  if (!match) throw Error("Missing " + selector);
  return match;
}
const detail = () => element('[aria-label="Selection details"]');
const dialog = () => element('[role="dialog"]');
const text = () => document.body.textContent ?? "";
async function flush() {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
  });
}
async function click(target: HTMLElement) {
  await act(async () => target.click());
  await flush();
}
async function input(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

async function mount(mode: FleetStatus["mode"] = "operator", search = "", snapshot = sample()) {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(Error("Tests must use the local fixture")));
  const status = vi
    .fn<FleetService["status"]>()
    .mockResolvedValue(mode === "unconfigured" ? { mode } : { mode, snapshot });
  const command = vi.fn<FleetService["command"]>().mockResolvedValue({ ok: true });
  const events = vi
    .fn<FleetService["events"]>()
    .mockResolvedValue({ events: [{ at: now, action: "held", index: 2, worker: "mac-east" }] });
  vi.mocked(createFleetService).mockReturnValue({ status, command, events });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const history = createMemoryHistory({ initialEntries: ["/fleet" + search] });
  const parent = createRootRoute({ component: Outlet });
  const route = createRoute({ getParentRoute: () => parent, path: "/fleet", component: FleetPage });
  const router = createRouter({ routeTree: parent.addChildren([route]), history });
  await router.load();
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
  );
  await flush();
  expect(status).toHaveBeenCalled();
  return {
    history,
    status,
    command,
    events,
    async refresh(value: FleetStatus | Error) {
      if (value instanceof Error) status.mockRejectedValue(value);
      else status.mockResolvedValue(value);
      await act(async () => {
        await client.refetchQueries({ queryKey: ["fleet", "status"] });
      });
      await flush();
    },
  };
}

it("keeps planning available without a coordinator and exports the reviewed workload only", async () => {
  const { status, command } = await mount("unconfigured");
  expect(text()).toContain("Try Fleet on this Mac");
  expect(text()).toContain("pnpm e2e:host:rehearse");
  expect(text()).toContain("RELAY_FLEET_VIEWER");
  expect(text()).toContain("5 Macs minimum");
  expect(text()).toContain("Use 7 Macs to cover one offline worker.");
  const [tests, machines, , minutes] =
    document.querySelectorAll<HTMLInputElement>('input[type="number"]');
  if (!tests || !machines || !minutes) throw Error("Missing planning controls");
  expect(tests.value).toBe("800");
  await input(machines, "0");
  expect(text()).toContain("No capacity");
  await input(minutes, "4");
  const download = button("Download suite.json");
  expect(download.disabled).toBe(true);
  expect(element('[role="alert"]').textContent).toMatch(/5 to 1440/);
  await input(minutes, "300");
  expect(text()).toContain("Every 5h across midnight");
  await input(tests, "300");
  const blob = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:suite");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await click(download);
  const saved = parseSuite(await (blob.mock.calls[0]![0] as Blob).text());
  expect(saved).toMatchObject({ target: "macOS", minimumTests: 300, periodMinutes: 300 });
  expect(saved).not.toHaveProperty("machines");
  expect(command).not.toHaveBeenCalled();
  expect(status).toHaveBeenCalledTimes(1);
});

it("keeps viewer navigation and hold evidence usable while hiding all write and event controls", async () => {
  const { command, events, history } = await mount("viewer");
  expect(text()).toContain("Read only");
  expect(text()).toContain("20 of 800 tests reported");
  expect(findButton("Cancel run")).toBeUndefined();
  expect(text()).not.toContain("Run activity");
  await click(button("Review hold"));
  expect(history.location.search).toContain("item=mac-east");
  expect(detail().textContent).toContain("Reserved here");
  expect(detail().textContent).toContain("Check the device before releasing it.");
  expect(findButton("Review hold", detail())).toBeUndefined();
  await click(button("nightly", detail()));
  expect(detail().textContent).toContain("Batches to review");
  await click(button("Failed assertion · 2 tests", detail()));
  expect(detail().textContent).toContain("Possible regression");
  expect(findButton("Assign owner")).toBeUndefined();
  expect(findButton("Resolve")).toBeUndefined();
  expect(command).not.toHaveBeenCalled();
  expect(events).not.toHaveBeenCalled();
});

it("excludes occupied shared devices, outdated builds and paused workers from ready capacity", async () => {
  await mount("operator", "?view=workers");
  expect(text()).toMatch(/Ready for work\s*1/);
  expect(text()).toContain("Build mismatch");
  const search = element<HTMLInputElement>('[aria-label="Search workers"]');
  await input(search, "phone-east waiting");
  expect(detail().textContent).toContain("Reserved by mac-east");
  expect(detail().textContent).toContain("mac-mini");
  await click(button("On hold"));
  expect(text()).toContain("No matches");
  await click(button("Clear filters"));
  expect(detail().textContent).toContain("mac-west");
});

it("requires inspection before releasing the selected hold and leaves enabling for a separate review", async () => {
  const { command, status } = await mount("operator", "?view=workers&item=mac-east");
  await click(button("Review hold", detail()));
  const release = button("Release hold", dialog());
  expect(release.disabled).toBe(true);
  await click(release);
  expect(command).not.toHaveBeenCalled();
  await click(element('[role="checkbox"]', dialog()).closest("label")!);
  expect(release.disabled).toBe(false);
  const refreshed = sample();
  refreshed.workers[2] = {
    id: "mac-east",
    targets: ["macOS"],
    seenAt: now,
    draining: true,
    online: false,
    controlRevision: 8,
  };
  status.mockResolvedValue({ mode: "operator", snapshot: refreshed });
  await click(release);
  expect(command).toHaveBeenCalledExactlyOnceWith({
    action: "acknowledge",
    worker: "mac-east",
    jobId: "nightly",
    index: 2,
    expectedUpdatedAt: now - 7000,
    recoveryId,
    confirmStopped: true,
  });
  expect(text()).toContain("Hold released");
  expect(button("Enable worker", detail())).toBeDefined();
  expect(findButton("Review hold", detail())).toBeUndefined();
});

it("only offers resolution after a verified recovery and submits the exact reviewed owner and revision", async () => {
  const { command, status } = await mount("operator", "?view=investigations");
  expect(detail().textContent).toContain("Compare both builds");
  expect(detail().textContent).toContain("Batch 2 · mac-east · Step 3 · Line 21");
  expect(detail().textContent).toContain("Earlier pass · baseline");
  expect(detail().textContent).toContain("e".repeat(64));
  expect(findButton("Resolve")).toBeUndefined();
  await click(button("Assign owner"));
  const field = element<HTMLInputElement>("input", dialog());
  const save = button("Save owner", dialog());
  await input(field, "not an owner");
  expect(save.disabled).toBe(true);
  await input(field, " team-login ");
  const assigned = sample();
  assigned.incidents[1]!.owner = "team-login";
  assigned.incidents[1]!.updatedAt = now;
  status.mockResolvedValue({ mode: "operator", snapshot: assigned });
  await click(save);
  expect(command).toHaveBeenCalledExactlyOnceWith({
    action: "review",
    id: incidentId,
    decision: "assign",
    jobId: "nightly",
    owner: "team-login",
    expectedOwner: null,
    expectedUpdatedAt: now - 4000,
  });
  expect(text()).toContain("Owner updated");
  await input(element<HTMLInputElement>('[aria-label="Search investigations"]'), "login-team");
  expect(detail().textContent).toContain("Possible flake");
  await click(button("Resolve", detail()));
  expect(element<HTMLInputElement>("input", dialog()).value).toBe("login-team");
  await click(button("Resolve", dialog()));
  expect(command).toHaveBeenLastCalledWith({
    action: "review",
    id: "d".repeat(64),
    decision: "resolve",
    jobId: "clean",
    owner: "login-team",
    expectedOwner: "login-team",
    expectedUpdatedAt: now - 1000,
  });
});

it("cancels a run at most once and includes the original digest", async () => {
  const { command } = await mount();
  await click(button("Cancel run", detail()));
  await click(button("Go back", dialog()));
  expect(command).not.toHaveBeenCalled();
  await click(button("Cancel run", detail()));
  const submit = button("Cancel run", dialog());
  await act(async () => {
    submit.click();
    submit.click();
  });
  await flush();
  expect(command).toHaveBeenCalledExactlyOnceWith({
    action: "cancel",
    jobId: "current",
    digest: "a".repeat(64),
  });
});

it("renders last known results without controls after a failed refresh, including inside a pending confirmation", async () => {
  const { refresh, command } = await mount("operator", "?view=workers&item=mac-west");
  await click(button("Pause worker", detail()));
  await refresh(Error("private-coordinator-password"));
  expect(text()).toContain("Fleet status unavailable");
  expect(text()).not.toContain("private-coordinator-password");
  expect(detail().textContent).toContain("mac-west");
  expect(findButton("Pause worker", detail())).toBeUndefined();
  const submit = button("Pause worker", dialog());
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(command).not.toHaveBeenCalled();
  await click(button("Go back", dialog()));
  await refresh({ mode: "viewer", snapshot: sample() });
  expect(text()).toContain("Read only");
  expect(findButton("Pause worker")).toBeUndefined();
  await refresh({ mode: "operator", snapshot: sample() });
  expect(button("Pause worker", detail())).toBeDefined();
});

it("refreshes after an ambiguous mutation error and suppresses retries and raw diagnostics", async () => {
  const { command, status } = await mount("operator", "?view=workers&item=mac-west");
  command.mockRejectedValue(Error("private-secret-token"));
  await click(button("Pause worker", detail()));
  await click(button("Pause worker", dialog()));
  expect(command).toHaveBeenCalledExactlyOnceWith({
    action: "drain",
    worker: "mac-west",
    expectedRevision: 7,
  });
  expect(status.mock.calls.length).toBeGreaterThanOrEqual(2);
  expect(dialog().textContent).toContain("Couldn’t confirm this change");
  expect(text()).not.toContain("private-secret-token");
  expect(findButton("Pause worker", dialog())).toBeUndefined();
  await click(button("Close", dialog()));
  expect(command).toHaveBeenCalledTimes(1);
});

it.each([
  {
    change: "worker revision",
    search: "?view=workers&item=mac-west",
    open: "Pause worker",
    submit: "Pause worker",
    update: (snapshot: FleetSnapshot) => {
      snapshot.workers[0]!.controlRevision = 8;
    },
  },
  {
    change: "hold timestamp",
    search: "?view=workers&item=mac-east",
    open: "Review hold",
    submit: "Release hold",
    update: (snapshot: FleetSnapshot) => {
      snapshot.jobs[1]!.shards[1]!.updatedAt = now;
    },
  },
  {
    change: "investigation owner",
    search: "?view=investigations",
    open: "Assign owner",
    submit: "Save owner",
    update: (snapshot: FleetSnapshot) => {
      snapshot.incidents[1]!.owner = "new-team";
    },
  },
  {
    change: "run digest",
    search: "?view=runs&item=current",
    open: "Cancel run",
    submit: "Cancel run",
    update: (snapshot: FleetSnapshot) => {
      snapshot.jobs[0]!.digest = "f".repeat(64);
    },
  },
])(
  "blocks a pending command when the $change changes during review",
  async ({ search, open, submit, update }) => {
    const { command, refresh } = await mount("operator", search);
    await click(button(open, detail()));
    if (open === "Review hold")
      await click(element('[role="checkbox"]', dialog()).closest("label")!);
    if (open === "Assign owner")
      await input(element<HTMLInputElement>("input", dialog()), "old-team");
    expect(button(submit, dialog()).disabled).toBe(false);
    const snapshot = sample();
    update(snapshot);
    await refresh({ mode: "operator", snapshot });
    expect(dialog().textContent).toContain("selection changed");
    expect(button(submit, dialog()).disabled).toBe(true);
    await click(button(submit, dialog()));
    expect(command).not.toHaveBeenCalled();
  },
);

it("loads run activity on demand and hides private failure details during a retry", async () => {
  const { events } = await mount("operator", "?view=runs&item=nightly");
  expect(events).not.toHaveBeenCalled();
  events.mockRejectedValueOnce(Error("private-event-token"));
  const activity = element<HTMLDetailsElement>("details", detail());
  await act(async () => {
    activity.open = true;
    activity.dispatchEvent(new Event("toggle"));
  });
  await flush();
  expect(events).toHaveBeenCalledExactlyOnceWith("nightly");
  expect(text()).not.toContain("private-event-token");
  await click(button("Retry", activity));
  expect(activity.textContent).toContain("Worker on hold · Batch 2 · mac-east");
  expect(events).toHaveBeenCalledTimes(2);
});

it("keeps an expired selection separate from other workers and restores search focus on return", async () => {
  const { history, refresh, command } = await mount("operator", "?view=workers&item=mac-east");
  expect(document.activeElement).toBe(detail());
  const snapshot = sample();
  snapshot.workers = snapshot.workers.filter((worker) => worker.id !== "mac-east");
  await refresh({ mode: "operator", snapshot });
  expect(detail().textContent).toContain("no longer in the latest fleet snapshot");
  expect(findButton("Pause worker", detail())).toBeUndefined();
  expect(findButton("Review hold", detail())).toBeUndefined();
  await click(button("Return to list", detail()));
  expect(history.location.search).not.toContain("item=");
  expect(document.activeElement).toBe(element('[aria-label="Search workers"]'));
  expect(detail().textContent).toContain("mac-west");
  expect(command).not.toHaveBeenCalled();
});

it("disables confirmation on wake while a stalled refresh leaves the last snapshot too old to trust", async () => {
  const { status, command } = await mount("operator", "?view=workers&item=mac-north");
  await click(button("Enable worker", detail()));
  const submit = button("Enable worker", dialog());
  expect(submit.disabled).toBe(false);
  let complete!: (value: FleetStatus) => void;
  const stalled = new Promise<FleetStatus>((resolve) => {
    complete = resolve;
  });
  status.mockReturnValue(stalled);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 22000);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await flush();
  expect(text()).toContain("Last known");
  expect(submit.disabled).toBe(true);
  await click(submit);
  expect(command).not.toHaveBeenCalled();
  await act(async () => {
    complete({ mode: "viewer", snapshot: sample() });
    await client.refetchQueries({ queryKey: ["fleet", "status"] });
  });
  await flush();
  expect(text()).toContain("Read only");
  expect(submit.disabled).toBe(true);
  expect(dialog().textContent).toContain("Live operator access is required");
});

it("opens the subset behind each fleet total, then removes the filter without changing the section", async () => {
  const { history } = await mount("operator");
  const metric = (label: string) =>
    Array.from(document.querySelectorAll("button")).find((b) => b.textContent?.startsWith(label))!;
  await click(metric("Ready for work"));
  expect(history.location.search).toContain("filter=ready");
  const rows = () => document.querySelectorAll("section[aria-label='Fleet workers'] li");
  expect(rows()).toHaveLength(1);
  expect(rows()[0]?.textContent).toContain("mac-west");
  await click(button("Ready"));
  expect(rows()).toHaveLength(5);
  await click(metric("Workers online"));
  expect(rows()).toHaveLength(4);
  await click(metric("Open investigations"));
  expect(document.querySelectorAll("section[aria-label='Fleet investigations'] li")).toHaveLength(
    1,
  );
  await click(metric("Tests queued"));
  expect(document.querySelectorAll("section[aria-label='Fleet runs'] li")).toHaveLength(1);
  expect(detail().textContent).toContain("current");
});

it("uses a compatible worker count and keeps tuning in a workload download", async () => {
  await mount("viewer", "?view=capacity");
  expect(text()).toContain("1 of 5 workers");
  await click(button("Model 1 available Mac"));
  const fields = document.querySelectorAll<HTMLInputElement>('input[type="number"]');
  expect(fields[1]?.value).toBe("1");
  await input(fields[4]!, "12");
  await input(fields[5]!, "25");
  await input(fields[6]!, "5");
  await input(fields[7]!, "180");
  expect(button("Download suite.json").disabled).toBe(true);
  await input(fields[7]!, "90");
  const target = element<HTMLInputElement>('input[list="fleet-targets"]');
  await input(target, "staging login");
  expect(button("Download suite.json").disabled).toBe(true);
  await input(target, "tablet");
  expect(text()).toContain("No worker advertises this target.");
  const blob = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:suite");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await click(button("Download suite.json"));
  const saved = parseSuite(await (blob.mock.calls[0]![0] as Blob).text());
  expect(saved).toMatchObject({
    target: "tablet",
    batch: 12,
    overheadSeconds: 25,
    reserveMinutes: 5,
    offsetMinutes: 90,
  });
});

it("uses verified test counts and labels old reports as batches", () => {
  const job = fixtureJobsForChart();
  const labels = () => testProgress(job).map((part) => [part.weight, part.label]);
  expect(labels()).toEqual([
    [19, "19 passed"],
    [1, "1 needs review"],
  ]);
  delete job.shards[1]!.passedTests;
  expect(labels()).toEqual([
    [1, "1 batch passed"],
    [1, "1 batch failed"],
  ]);
});
function fixtureJobsForChart(): FleetJob {
  return {
    id: "daily",
    createdAt: 1,
    deadline: 30,
    digest: "0".repeat(64),
    status: "failed",
    target: "desktop",
    tests: 20,
    shards: [
      { index: 1, tests: 10, state: "passed", updatedAt: 9 },
      { index: 2, tests: 10, state: "failed", passedTests: 9, updatedAt: 10 },
    ],
  };
}

it("confirms a verified failure subset separately from a full rerun", async () => {
  const snapshot = sample();
  const job = snapshot.jobs[0]!;
  job.status = "failed";
  job.failedRerunTests = 2;
  job.shards[1] = { ...job.shards[1]!, state: "failed", passedTests: 778 };
  const { command } = await mount("operator", "?view=runs&item=current", snapshot);
  expect(button("Rerun all (800)", detail())).toBeDefined();
  await click(button("Rerun failures (2)", detail()));
  expect(dialog().textContent).toContain("entire serial groups");
  expect(command).not.toHaveBeenCalled();
  await click(button("Rerun failures", dialog()));
  expect(command).toHaveBeenCalledExactlyOnceWith({
    action: "rerun",
    scope: "failed",
    jobId: job.id,
    digest: job.digest,
    requestId: expect.any(String),
  });
});
