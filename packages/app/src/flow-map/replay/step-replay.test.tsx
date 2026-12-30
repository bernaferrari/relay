import { fixtureAt } from "../../fixture-at";
/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { FlowCase } from "../model";
import { StepReplay } from "./step-replay";

const frame =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAC0lEQVR4AWP4DwQACfsD/c8LaHIAAAAASUVORK5CYII=";
const item: FlowCase = {
  id: "document",
  group: "Projects",
  target: "macOS",
  title: "Open a document",
  status: "failed",
  steps: [
    { label: "Unstarted", status: "planned", frame: "data:image/png;base64,BBBB" },
    {
      label: "Open editor",
      status: "passed",
      durationMs: 1000,
      frame,
      actions: [
        { label: "Focus window", status: "passed", offsetMs: 0, durationMs: 100 },
        { label: "Enter text", status: "passed", offsetMs: 250, durationMs: 500 },
        { label: "No offset", status: "passed", durationMs: 20 },
        { label: "Outside step", status: "passed", offsetMs: 1000, durationMs: 50 },
      ],
      actionsTruncated: true,
    },
    { label: "Optional", status: "skipped" },
    {
      label: "Save changes",
      status: "failed",
      durationMs: 2000,
      from: "Editor",
      to: "Files",
      check: "The new file appears.",
    },
    { label: "Not finished", status: "running" },
  ],
};

let root: Root;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function get<T extends HTMLElement = HTMLElement>(selector: string) {
  const found = document.querySelector<T>(selector);
  if (!found) throw Error("Missing control " + selector);
  return found;
}
const dialog = () => get<HTMLDialogElement>("dialog");
const range = () => get<HTMLInputElement>('input[aria-label="Playback position"]');
const pace = () => get<HTMLSelectElement>('select[aria-label="Playback pace"]');
const control = (name: string) => get<HTMLButtonElement>('button[aria-label="' + name + '"]');
const current = () => get('[aria-current="step"]').getAttribute("aria-label");
const active = () =>
  Array.from(
    document.querySelectorAll('[data-active="true"] span:not([role])'),
    (span) => span.textContent,
  );
const click = async (node: HTMLElement) => act(async () => node.click());
const open = () => click(get('[data-slot="replay-start"]'));
async function press(key: string, node: HTMLElement = dialog(), init: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  await act(async () => {
    node.dispatchEvent(event);
  });
  return event.defaultPrevented;
}
async function seek(ms: number) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      range(),
      String(ms),
    );
    range().dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function rate(value: string) {
  await act(async () => {
    pace().value = value;
    pace().dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function advance(ms: number) {
  await act(async () => {
    vi.advanceTimersByTime(ms);
  });
}

async function render(index = 1, record = item) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "performance"] });
  const onInspect = vi.fn(),
    outerKey = vi.fn(),
    run = vi.fn(),
    request = vi.fn();
  vi.stubGlobal("fetch", request);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <form
        onKeyDown={outerKey}
        onSubmit={(event) => {
          event.preventDefault();
          run();
        }}
      >
        <StepReplay item={record} date="Dec 29, 10:25 AM" index={index} onInspect={onInspect} />
      </form>,
    ),
  );
  return { onInspect, outerKey, run, request };
}

it("does not offer playback for declarations, skipped steps or a running step", async () => {
  await render(0, {
    ...item,
    steps: [fixtureAt(item.steps, 0), fixtureAt(item.steps, 2), fixtureAt(item.steps, 4)],
  });
  expect(document.querySelector("button,dialog")).toBeNull();
});

it("opens paused at the exact selected result, exposes its outcome, and never substitutes another capture", async () => {
  const { onInspect, run, request } = await render(3);
  expect(dialog().open).toBe(false);
  expect(document.querySelector("img")).toBeNull();
  await open();
  expect(dialog().open).toBe(true);
  expect(get("dialog header").textContent).toContain("Open a document");
  expect(get("dialog header").textContent).toContain("Dec 29, 10:25 AM · macOS · 1 screenshot");
  expect(
    Array.from(document.querySelectorAll('[data-slot="replay-clips"] button'), (el) =>
      el.getAttribute("aria-label"),
    ),
  ).toEqual(["Step 2 · Open editor", "Step 4 · Save changes"]);
  await advance(10000);
  expect(current()).toBe("Step 4 · Save changes");
  const outcome = get('[data-slot="replay-image"]');
  expect(outcome.querySelector("img")).toBeNull();
  expect(outcome.textContent).toContain("No screenshot for this step");
  expect(outcome.textContent).toContain("Editor → Files");
  const detail = get('[data-slot="replay-detail"]');
  expect(detail.textContent).toContain("Step 4 of 5");
  expect(detail.textContent).toContain("Failed");
  expect(detail.textContent).toContain("2.00 s");
  expect(detail.textContent).toContain("The new file appears.");
  expect(control("Next recorded step").disabled).toBe(true);
  await click(control("Previous recorded step"));
  expect(get<HTMLImageElement>('[data-slot="replay-image"] img').src).toBe(frame);
  expect(control("Previous recorded step").disabled).toBe(true);
  await click(control("Step 4 · Save changes"));
  expect(get('[data-slot="replay-image"]').querySelector("img")).toBeNull();
  expect(onInspect).not.toHaveBeenCalled();
  await click(get("dialog header button"));
  expect(onInspect).toHaveBeenCalledExactlyOnceWith(3);
  expect(dialog().open).toBe(false);
  expect(document.querySelector('[data-slot="replay-view"]')).toBeNull();
  expect(run).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it("scopes keyboard navigation to the dialog and leaves native control shortcuts alone", async () => {
  const { outerKey } = await render(2);
  await open();
  expect(current()).toBe("Step 2 · Open editor");
  expect(await press("ArrowRight", range())).toBe(false);
  expect(await press("End", pace())).toBe(false);
  expect(await press(" ", control("Play steps"))).toBe(false);
  expect(await press("ArrowRight", dialog(), { metaKey: true })).toBe(false);
  expect(current()).toBe("Step 2 · Open editor");
  expect(await press("ArrowRight")).toBe(true);
  expect(current()).toBe("Step 4 · Save changes");
  await press("ArrowLeft");
  expect(current()).toBe("Step 2 · Open editor");
  await press("End");
  expect(current()).toBe("Step 4 · Save changes");
  await press("Home");
  expect(current()).toBe("Step 2 · Open editor");
  expect(await press(" ")).toBe(true);
  await advance(200);
  expect(range().valueAsNumber).toBe(200);
  await press(" ");
  await advance(500);
  expect(range().valueAsNumber).toBe(200);
  expect(outerKey).not.toHaveBeenCalled();
});

it("tracks action offsets and gaps in recorded time and keeps the same instant when pace changes", async () => {
  await render();
  await open();
  const actions = document.querySelectorAll<HTMLButtonElement>(
    '[data-slot="replay-detail"] section button',
  );
  expect(active()).toEqual(["Focus window"]);
  expect(fixtureAt(actions, 2).disabled).toBe(true);
  expect(fixtureAt(actions, 3).disabled).toBe(true);
  expect(dialog().textContent).toContain("Some actions are omitted.");
  await seek(300);
  expect(active()).toEqual([]);
  await click(fixtureAt(actions, 1));
  expect(active()).toEqual(["Enter text"]);
  expect(range().valueAsNumber).toBe(600);
  expect(range().getAttribute("aria-valuetext")).toBe("0:00.6 · Open editor");
  await rate("2");
  expect(range().valueAsNumber).toBe(125);
  expect(range().max).toBe("1500");
  expect(active()).toEqual(["Enter text"]);
  await seek(375);
  expect(active()).toEqual([]);
  await seek(1000);
  expect(current()).toBe("Step 4 · Save changes");
  await rate("steps");
  expect(range().valueAsNumber).toBe(3600);
  await click(control("Play steps"));
  await seek(1800);
  await advance(1000);
  expect(range().valueAsNumber).toBe(1800);
  expect(control("Play steps").disabled).toBe(false);
});

it("selects the next action exactly at a shared boundary after fractional playback scaling", async () => {
  const clip = {
    ...fixtureAt(item.steps, 1),
    durationMs: 1000,
    actions: [
      { label: "First", status: "passed" as const, offsetMs: 0, durationMs: 111 },
      { label: "Second", status: "passed" as const, offsetMs: 111, durationMs: 25 },
    ],
  };
  await render(0, { ...item, steps: [clip] });
  await open();
  expect(active()).toEqual(["First"]);
  await click(get('[data-slot="replay-detail"] section button:nth-of-type(2)'));
  // 111 / 1000 × 2400 maps back to 110.99999999999999 without normalization.
  expect(range().valueAsNumber).toBeCloseTo(266.4);
  expect(active()).toEqual(["Second"]);
  await rate("1");
  expect(active()).toEqual(["Second"]);
  await seek(136);
  expect(active()).toEqual([]);
});

it("stops at the last result, restarts only on demand, and cancels playback on hide or close", async () => {
  const { onInspect, run, request } = await render();
  await open();
  await rate("4");
  await click(control("Play steps"));
  await advance(250);
  expect(current()).toBe("Step 4 · Save changes");
  await advance(500);
  expect(range().valueAsNumber).toBe(750);
  await click(control("Restart playback"));
  expect(current()).toBe("Step 2 · Open editor");
  await advance(100);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await advance(1000);
  expect(range().valueAsNumber).toBe(100);
  await click(control("Play steps"));
  await click(control("Close replay"));
  expect(dialog().open).toBe(false);
  expect(document.querySelector('[data-slot="replay-view"]')).toBeNull();
  await advance(1000);
  await open();
  expect(range().valueAsNumber).toBe(0);
  await advance(1000);
  expect(range().valueAsNumber).toBe(0);
  expect(onInspect).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();
  expect(request).not.toHaveBeenCalled();
});

it.each([undefined, 0])(
  "offers only even steps and avoids false active actions for a %s duration",
  async (durationMs) => {
    await render(0, {
      ...item,
      steps: [{ ...fixtureAt(item.steps, 1), durationMs }, fixtureAt(item.steps, 3)],
    });
    await open();
    expect(Array.from(pace().options, (option) => option.value)).toEqual(["steps"]);
    expect(range().max).toBe("4800");
    expect(get<HTMLButtonElement>('[data-slot="replay-detail"] section button').disabled).toBe(
      true,
    );
    expect(active()).toEqual([]);
    await seek(1200);
    expect(active()).toEqual([]);
  },
);
