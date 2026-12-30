/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { type History, type MapRun } from "../history";
import type { FlowCase } from "../model";
import { QualityView } from "./quality-view";

let root: Root;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

function slot(name: string) {
  const element = document.querySelector<HTMLElement>(`[data-slot="${name}"]`);
  if (!element) throw Error("Missing " + name);
  return element;
}

async function click(button: HTMLElement) {
  await act(async () => button.click());
}

async function render(size = 3) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const cases: FlowCase[] = Array.from({ length: size }, (_, i) => ({
    title: "New document " + i,
    id: "t" + i,
    group: "Editor",
    target: "macOS",
    status: "planned",
    steps: [],
  }));
  const runs: MapRun[] = Array.from({ length: 17 }, (_, i) => ({
    id: "r" + i,
    startedAt: Date.UTC(2026, 0, 1, i),
    status: i === 0 ? "incomplete" : i === 5 ? "failed" : "passed",
    results:
      i === 0
        ? new Map()
        : new Map([
            ["t0", { status: i === 5 ? "failed" : "passed", durationMs: i === 16 ? 5000 : 2000 }],
            ["t1", { status: "passed", durationMs: 1000 }],
          ]),
  }));
  const history: History = { read: vi.fn(), select: vi.fn(), overview: "Latest", runs };
  const review = vi.fn();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(<QualityView cases={cases} history={history} onReview={review} />),
  );
  return { history, cases, review };
}
function button(name: string) {
  const control = Array.from(document.querySelectorAll("button")).find((b) =>
    (b.getAttribute("aria-label") || b.textContent || "").startsWith(name),
  );
  if (!control) throw Error("Missing button " + name);
  return control;
}

it("keeps run selection local and routes each result to the matching case and execution", async () => {
  const { history, cases, review } = await render();
  expect(slot("quality-focus").textContent).toContain("Latest run");
  await click(button("Failures"));
  expect(slot("quality-rows").children.length).toBe(1);
  await click(slot("quality-name"));
  expect(review).toHaveBeenLastCalledWith(cases[0], "r5");
  await click(slot("quality-speed"));
  expect(review).toHaveBeenLastCalledWith(cases[0], "r16");
  await click(button("Show older runs"));
  await click(button("Inspect run 6 "));
  expect(slot("quality-focus").textContent).toContain("1 failed");
  await click(slot("quality-timeline").querySelector<HTMLElement>('[data-active="true"]')!);
  expect(review).toHaveBeenLastCalledWith(cases[0], "r5");
  await click(button("Show older runs"));
  expect(slot("quality-focus").textContent).toContain("No results for these tests");
  expect(slot("quality-timeline").querySelector("button")).toBeNull();
  expect(history.read).not.toHaveBeenCalled();
  expect(history.select).not.toHaveBeenCalled();
});

it("recomputes results within the range, bounds large inventories and keeps missing tests unlinked", async () => {
  await render(802);
  expect(slot("quality-rows").children.length).toBe(30);
  await click(button("Next tests"));
  expect(slot("quality-pages").textContent).toContain("31–60 of 802");
  await click(button("No result"));
  expect(slot("quality-pages").textContent).toContain("1–30 of 800");
  expect(slot("quality-rows").querySelector("button:enabled")).toBeNull();
  const range = document.querySelector<HTMLSelectElement>('[aria-label="Runs to analyze"]')!;
  await act(async () => {
    range.value = "10";
    range.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(slot("quality-distribution").textContent).toContain("20 passed");
  expect(slot("quality-tools").textContent).not.toContain("Failures");
  await click(button("Slower passes"));
  expect(slot("quality-rows").children.length).toBe(1);
  expect(slot("quality-speed").textContent).toContain("+3.00 s");
});

it("uses a single tab stop to scrub across the timing chart", async () => {
  const { review, cases } = await render(1);
  const bars = Array.from(slot("quality-bars").querySelectorAll("button"));
  expect(bars.filter((b) => b.tabIndex === 0)).toEqual([bars.at(-1)]);
  async function press(index: number, key: string) {
    await act(async () => {
      bars
        .at(index)!
        .dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
    });
  }
  await press(-1, "Home");
  expect(document.activeElement).toBe(bars[0]);
  expect(bars[0]?.getAttribute("aria-pressed")).toBe("true");
  await press(0, "ArrowRight");
  expect(document.activeElement).toBe(bars[1]);
  expect(bars.filter((b) => b.tabIndex === 0)).toEqual([bars[1]]);
  await click(button("Open run"));
  expect(review).toHaveBeenLastCalledWith(cases[0], "r2");
  await press(1, "End");
  expect(document.activeElement).toBe(bars.at(-1));
});

it("keeps diagnostic recordings out of default totals and allows deliberate selection", async () => {
  const { history, cases, review } = await render();
  const trace: MapRun = {
    id: "trace",
    startedAt: Date.UTC(2027, 0, 1),
    status: "failed",
    launchMode: "trace",
    results: new Map([["t1", { status: "failed", finding: "precondition", build: "2.1" }]]),
  };
  await act(async () =>
    root.render(
      <QualityView
        cases={cases}
        history={{ ...history, runs: [trace, ...history.runs] }}
        onReview={review}
      />,
    ),
  );
  const mode = document.querySelector<HTMLSelectElement>('select[aria-label="Execution mode"]')!;
  expect(mode.value).toBe("routine");
  expect(slot("quality-distribution").textContent).toContain("1 failed");
  await act(async () => {
    mode.value = "trace";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await click(button("Inspect issues"));
  expect(slot("quality-assessment").textContent).toContain("Unexpected starting state");
  await click(slot("quality-assessment").querySelector<HTMLElement>(":scope > button")!);
  expect(review).toHaveBeenLastCalledWith(cases[1], "trace");
});
