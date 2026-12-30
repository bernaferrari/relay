import { fixtureAt } from "../fixture-at";
/** @jsxImportSource react */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { FlowMap } from "./flow-map";
import { selectReport, summarize, type History, type OfflineRun } from "./history";
import type { FlowCase } from "./model";

let root: Root;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function result(title: string, ms: number, status: "passed" | "failed" = "passed"): FlowCase {
  return {
    id: title,
    title,
    group: "Editor",
    target: "desktop",
    status,
    durationMs: ms + 50,
    steps: [
      { label: "Open editor", status: "passed", durationMs: 50 },
      { label: title, status, durationMs: ms },
    ],
  };
}

function get<T extends HTMLElement = HTMLElement>(selector: string): T {
  const element = document.querySelector<T>(selector);
  if (!element) throw new Error("Missing element " + selector);
  return element;
}
function control(label: string) {
  return get<HTMLButtonElement>(`button[aria-label="${label}"]`);
}
function button(text: string, within = "body") {
  const item = Array.from(get(within).querySelectorAll("button")).find((el) =>
    el.textContent?.includes(text),
  );
  if (!item) throw new Error("Missing button " + text);
  return item;
}
async function click(element: HTMLButtonElement) {
  await act(async () => element.click());
}
const baseline = () => get<HTMLSelectElement>('[aria-label="Comparison baseline"]');
const step = () => get('[data-slot="review-step"]');
async function compare(id: string) {
  await act(async () => {
    const select = baseline();
    select.value = id;
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function press(element: HTMLElement, key: string) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => {
    element.dispatchEvent(event);
  });
  return event;
}

function deferredRead() {
  let finish!: (items: FlowCase[]) => void;
  const pending = new Promise<FlowCase[]>((done) => {
    finish = done;
  });
  return { pending, finish };
}

// Reports are supplied newest first, just as they are by the offline map.
async function review(
  reports: Record<string, FlowCase[]>,
  options: Pick<History, "current" | "loadFrame" | "loadMovie"> & { read?: History["read"] } = {},
) {
  const runs: OfflineRun[] = Object.entries(reports).map(([id, cases], i) => ({
    id,
    startedAt: Date.UTC(2026, 0, 10 - i),
    status: "complete",
    durationMs: 1000,
    cases,
  }));
  const latest = new Map<string, FlowCase>();
  for (const { cases } of runs) {
    for (const item of cases) if (!latest.has(item.id)) latest.set(item.id, item);
  }
  const inventory = [...latest.values()];
  const history: History = {
    runs: runs.map(summarize),
    overview: "Latest per test",
    select: vi.fn(),
    read:
      options.read ??
      vi.fn(async (id: string) => {
        const items = reports[id];
        if (!items) throw Error("Missing report " + id);
        return items;
      }),
    loadFrame: options.loadFrame,
    loadMovie: options.loadMovie,
  };
  function MapWithHistory() {
    const [current, setCurrent] = useState(options.current);
    return (
      <FlowMap
        name="Editor"
        cases={selectReport(
          inventory,
          runs.find((run) => run.id === current),
        )}
        history={{
          ...history,
          current,
          select(id) {
            history.select(id);
            setCurrent(id);
          },
        }}
      />
    );
  }
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<MapWithHistory />));
  await click(button("Run history", '[aria-label="Map view"]'));
  return history;
}

it("opens the chosen failure against the last passing result for this test and stops at a changed path", async () => {
  const changed = result("Save draft", 100);
  fixtureAt(changed.steps, 0).key = "different editor";
  const history = await review(
    {
      latest: [changed],
      chosen: [result("Save draft", 420, "failed")],
      failed: [result("Save draft", 350, "failed")],
      unrelated: [result("Print", 100)],
      passing: [result("Save draft", 150), result("Print", 100, "failed")],
    },
    { current: "chosen" },
  );
  expect(get('[data-slot="run-point"][aria-pressed="true"]').textContent).toContain("470 ms");
  expect(step().textContent).toContain("Step 2 of 2");
  expect(step().dataset.result).toBe("failed");
  expect(baseline().value).toBe("passing");
  expect(Array.from(baseline().options, (o) => o.value)).toEqual([
    "",
    "latest",
    "failed",
    "passing",
  ]);
  expect(get('[data-slot="review-heading"]').textContent).not.toContain("than baseline");
  expect(step().textContent).toContain("270 ms slower");
  expect(get('[data-slot="review-comparison"]').textContent).toContain("Baseline 150 ms");
  expect(history.read).toHaveBeenCalledTimes(2);

  await compare("latest");
  expect(step().textContent).toContain("The paths differ");
  expect(step().querySelector('[data-slot="review-comparison"]')).toBeNull();
  expect(step().textContent).not.toContain("slower");
  await compare("");
  expect(step().textContent).not.toContain("The paths differ");
  expect(get('[data-slot="review-heading"]').textContent).not.toContain("than baseline");
});

it("jumps directly to a failure and swaps back and forth at the same matching step", async () => {
  const failed = result("Save draft", 420, "failed");
  fixtureAt(failed.steps, 1).actions = [
    { label: "Verify saved state", status: "failed", durationMs: 320 },
  ];
  await review({
    latest: [result("Save draft", 90)],
    unrelated: [result("Print", 100, "failed")],
    broken: [failed],
    earlier: [result("Save draft", 240)],
  });
  await click(button("Last failure"));
  expect(get('[data-slot="review-failed-action"]').textContent).toContain("Verify saved state");
  expect(baseline().value).toBe("earlier");
  await click(control("Previous step"));
  await click(control("Swap selected run and baseline"));
  expect(baseline().value).toBe("broken");
  expect(step().textContent).toContain("Step 1 of 2");
  await click(control("Swap selected run and baseline"));
  expect(step().textContent).toContain("Step 1 of 2");
  expect(baseline().value).toBe("earlier");
  await compare("");
  expect(control("Swap selected run and baseline").disabled).toBe(true);
});

it("keeps the run strip keyboard controls independent from step navigation", async () => {
  await review({
    latest: [result("Print", 180)],
    earlier: [result("Print", 120)],
    oldest: [result("Print", 75)],
  });
  const activeRun = () => get('[data-slot="run-point"][aria-pressed="true"]');
  await press(activeRun(), "ArrowLeft");
  expect(step().textContent).toContain("120 ms");
  await press(activeRun(), "Home");
  expect(step().textContent).toContain("75 ms");
  await press(activeRun(), "End");
  expect(step().textContent).toContain("180 ms");
});

it("retains screenshot comparison but suppresses timing claims between different builds", async () => {
  const failed = { ...result("Save draft", 420, "failed"), build: "3.1" };
  const older = { ...result("Save draft", 160), build: "3.0" };
  fixtureAt(older.steps, 1).frame = "data:image/png;base64,AA==";
  await review({ latest: [failed], older: [older] });
  await compare("older");
  expect(get('[data-slot="history-warning"]').textContent).toContain("app build");
  expect(step().querySelector('[data-slot="review-capture"]')).not.toBeNull();
  expect(step().textContent).not.toContain("slower");
  expect(step().querySelector('[data-slot="review-comparison"]')).toBeNull();
});

it("keeps the newly selected run when an earlier read completes late", async () => {
  const latest = result("Save draft", 850, "failed");
  const older = result("Save draft", 320, "failed");
  const { pending, finish } = deferredRead();
  await review(
    { latest: [latest], older: [older] },
    {
      read: async (id) => (id === "latest" ? pending : [older]),
    },
  );
  expect(get('[role="status"]').textContent).toContain("Loading run");
  await click(control("Previous run"));
  expect(control("Previous run").disabled).toBe(true);
  expect(step().textContent).toContain("320 ms");
  await act(async () => finish([latest]));
  expect(step().textContent).toContain("320 ms");
  expect(step().textContent).not.toContain("850 ms");
  await click(control("Next run"));
  expect(control("Next run").disabled).toBe(true);
  expect(step().textContent).toContain("850 ms");
});

it("keeps the selected result visible while retrying a new baseline and ignores the old baseline's late response", async () => {
  const reports = {
    chosen: [result("Save draft", 410, "failed")],
    recent: [result("Save draft", 350)],
    older: [result("Save draft", 110)],
  };
  const { pending, finish } = deferredRead();
  let available = false;
  const read = vi.fn(async (id: string) => {
    if (id === "chosen") return reports.chosen;
    if (id === "recent") return pending;
    if (!available) throw new Error("private backend detail");
    return reports.older;
  });
  await review(reports, { read });
  expect(read).toHaveBeenCalledWith("recent");
  await compare("older");
  expect(get('[role="alert"]').textContent).toContain("Baseline unavailable");
  expect(step().textContent).toContain("410 ms");
  expect(step().textContent).not.toContain("slower");
  available = true;
  await click(button("Retry", '[role="alert"]'));
  expect(step().textContent).toContain("300 ms slower");
  await act(async () => finish(reports.recent));
  expect(baseline().value).toBe("older");
  expect(step().textContent).toContain("300 ms slower");
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it("preserves the selected run across tests when possible and resets the baseline per test", async () => {
  await review(
    {
      newest: [result("Print", 650), result("Export", 780)],
      chosen: [result("Save draft", 410, "failed"), result("Print", 270)],
      earlier: [result("Save draft", 180), result("Print", 120)],
    },
    { current: "chosen" },
  );
  await compare("");
  const tests = '[aria-label="Tests with run history"]';
  await click(button("Print", tests));
  expect(step().textContent).toContain("270 ms");
  expect(baseline().value).toBe("earlier");
  expect(step().textContent).toContain("150 ms slower");
  await click(button("Export", tests));
  expect(step().textContent).toContain("780 ms");
  expect(document.querySelector('[aria-label="Comparison baseline"]')).toBeNull();
  expect(control("Previous run").disabled).toBe(true);
  expect(control("Next run").disabled).toBe(true);
});

it("loads a recording only on request, seeks on step changes and releases the video on run change", async () => {
  const item = result("Print", 900, "failed");
  fixtureAt(item.steps, 0).startedAt = 1000;
  fixtureAt(item.steps, 1).startedAt = 1400;
  item.observation = {
    version: 1,
    mode: "trace",
    platform: "macOS",
    startedAt: 1000,
    endedAt: 2500,
    states: [],
    samples: [],
    video: { path: "desktop-window.mp4", startedAt: 1020, endedAt: 2480, coveredFrames: 1 },
  };
  const loadMovie = vi.fn(
    async (_run: string, _test: string, _signal: AbortSignal) =>
      new Blob(["fixture"], { type: "video/mp4" }),
  );
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:only-this-run");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  await review({ latest: [item], older: [result("Print", 100)] }, { loadMovie });
  expect(loadMovie).not.toHaveBeenCalled();
  expect(get('[data-slot="trace-panel"]').textContent).toContain("Those frames were omitted");
  await click(button("Load window recording"));
  expect(loadMovie).toHaveBeenCalledWith("latest", "Print", expect.any(AbortSignal));
  const video = get<HTMLVideoElement>("video");
  Object.defineProperty(video, "readyState", { value: 2 });
  const pause = vi.spyOn(video, "pause").mockImplementation(() => {});
  await act(async () => {
    video.dispatchEvent(new Event("loadedmetadata"));
  });
  expect(video.currentTime).toBeCloseTo(0.38);
  await click(button("Open editor", '[data-slot="review-step-list"]'));
  expect(pause).toHaveBeenCalled();
  expect(video.currentTime).toBe(0);
  expect(get('[data-slot="trace-panel"]').textContent).toContain(
    "Recording starts 20 ms into this step",
  );
  expect(loadMovie).toHaveBeenCalledTimes(1);
  await click(control("Previous run"));
  expect(document.querySelector("video")).toBeNull();
  expect(fixtureAt(loadMovie.mock.calls, 0)[2].aborted).toBe(true);
  expect(revoke).toHaveBeenCalledWith("blob:only-this-run");
});

it("retries unavailable evidence and releases its object URL when leaving the step", async () => {
  const frame = "relay-run-frame://run/opaque";
  const failed = result("Save draft", 380, "failed");
  fixtureAt(failed.steps, 1).frame = frame;
  let available = false;
  const loadFrame = vi.fn(async () => {
    if (!available) throw new Error("private backend detail");
    return new Blob(["fixture"], { type: "image/png" });
  });
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:review-frame");
  const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  await review({ latest: [failed] }, { loadFrame });
  expect(loadFrame).toHaveBeenCalledWith(frame);
  expect(step().textContent).toContain("Capture unavailable");
  expect(step().textContent).not.toContain("private backend detail");
  expect(step().querySelector("img")).toBeNull();
  available = true;
  await click(button("Retry", '[data-slot="review-capture"]'));
  expect(get('[data-slot="review-capture"] img').getAttribute("src")).toBe("blob:review-frame");
  await click(control("Previous step"));
  expect(revoke).toHaveBeenCalledWith("blob:review-frame");
  expect(step().textContent).toContain("No screenshot was retained");
  expect(step().querySelector("img")).toBeNull();
});

it("navigates steps by keyboard without hijacking the baseline selector and opens the exact step on the map", async () => {
  const history = await review(
    {
      latest: [result("Save draft", 250)],
      earlier: [result("Save draft", 400, "failed")],
    },
    { current: "latest" },
  );
  await click(control("Previous run"));
  expect((await press(baseline(), "ArrowLeft")).defaultPrevented).toBe(false);
  expect(step().textContent).toContain("Step 2 of 2");
  const main = get('[aria-label="Run comparison"]');
  expect((await press(main, "ArrowLeft")).defaultPrevented).toBe(true);
  expect(control("Previous step").disabled).toBe(true);
  expect(step().textContent).toContain("Step 1 of 2");
  await press(main, "ArrowRight");
  expect(control("Next step").disabled).toBe(true);
  await press(main, "ArrowLeft");
  await click(button("Show on map"));
  expect(history.select).toHaveBeenCalledWith("earlier");
  expect(document.querySelector('[aria-label="Run comparison"]')).toBeNull();
  expect(get<HTMLSelectElement>('[aria-label="Execution on map"]').value).toBe("earlier");
  expect(get('[data-slot="flow-detail"] h2').textContent).toBe("Open editor");
  await click(button("Run history", '[aria-label="Map view"]'));
  expect(step().textContent).toContain("Step 1 of 2");
  await click(control("Next step"));
  expect(step().textContent).toContain("400 ms");
});

it("filters the project tape to actual captures and selects the newest matching run", async () => {
  const withImage = result("Save draft", 100);
  fixtureAt(withImage.steps, 0).frame = "data:image/png;base64,AA==";
  const history = await review(
    { latest: [result("Save draft", 300)], visual: [withImage], other: [result("Print", 250)] },
    { current: "latest" },
  );
  await click(button("Test tree", '[aria-label="Map view"]'));
  await click(control("Runs with captures"));
  expect(history.select).toHaveBeenCalledWith("visual");
  expect(document.querySelectorAll('[data-slot="run-point"]')).toHaveLength(1);
  expect(control("Runs with captures").getAttribute("aria-pressed")).toBe("true");
  await click(control("Runs with captures"));
  expect(document.querySelectorAll('[data-slot="run-point"]')).toHaveLength(3);
});
