import { fixtureAt } from "../../fixture-at";
/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { FlowCase, FlowStep } from "../model";
import { ScreenAtlas } from "./screen-atlas";
import { buildAtlas, filterScreens } from "./screens";

const step: FlowStep = {
  key: "open",
  from: "Home",
  to: "Editor",
  label: "Open file",
  check: "File is visible",
  status: "passed",
};
const shot = "data:image/png;base64,AAAA";
const second = "data:image/png;base64,BBBB";

function journey(id: string, steps: FlowStep[]): FlowCase {
  return { id, title: id, group: id, target: "Mac", status: "passed", steps };
}

it("links shared screens within a target without merging different checks or unnamed actions", () => {
  const first = journey("Create", [step]);
  const another = journey("Edit", [
    { ...step, status: "skipped" },
    { ...step, check: "File is blank" },
    { ...step, key: undefined },
    { ...step, key: undefined },
  ]);
  const other = { ...journey("Mobile", [step]), target: "Phone" };
  const { screens, routes, passed } = buildAtlas([first, another, other]);
  expect(screens).toHaveLength(4);
  expect(routes).toBe(5);
  expect(passed).toBe(5);
  const home = fixtureAt(screens, 0);
  expect(home.tests.size).toBe(2);
  expect(home.outgoing).toHaveLength(4);
  expect(fixtureAt(home.outgoing, 0).visits.map((v) => v.item.id)).toEqual(["Create", "Edit"]);
  expect(fixtureAt(screens, 1).incoming[0]).toBe(fixtureAt(home.outgoing, 0));
  expect(fixtureAt(home.outgoing, 0).status).toBe("passed");
  expect(filterScreens(screens, "CREATE", "all")).toHaveLength(2);
  expect(filterScreens(screens, "open file", "all")).toHaveLength(4);
  expect(filterScreens(screens, "phone", "all")).toHaveLength(2);
});

it("retains a failed visit without crediting its image, guesses or planned arrivals", () => {
  const failed = { ...step, status: "failed", frame: shot } as const;
  const records = buildAtlas([
    journey("Create", [failed, { ...step, to: "Picker", status: "planned" }]),
    journey("Next", [{ ...step, to: "Search", status: "skipped" }]),
    journey("Anonymous", [{ label: "Click", frame: shot, status: "passed" }]),
    { ...journey("Changed", [{ ...step, frame: shot }]), mismatch: true },
    { ...journey("Unbound", [{ ...step, frame: shot }]), unbound: true },
  ]);
  expect(records.passed).toBe(0);
  expect(records.unmapped.map((c) => c.id)).toEqual(["Anonymous", "Changed", "Unbound"]);
  expect(filterScreens(records.screens, "", "captures")).toHaveLength(0);
  expect(filterScreens(records.screens, "", "unreached")).toHaveLength(4);
  expect(filterScreens(records.screens, "", "issues").map((s) => s.name)).toEqual([
    "Home",
    "Editor",
  ]);
  expect(fixtureAt(records.screens, 0).outgoing.map((r) => r.status)).toEqual([
    "failed",
    "planned",
    "skipped",
  ]);
  const partial = buildAtlas([journey("Retry", [failed, { ...step, frame: second }])]);
  expect(partial.passed).toBe(1);
  expect(fixtureAt(partial.screens, 0).issues).toBe(1);
  expect(fixtureAt(partial.screens, 0).captures.map((v) => v.step.frame)).toEqual([second]);
});

it("shows a loop once and keeps every exact occurrence", () => {
  const loop = { ...step, from: "Editor" };
  const result = buildAtlas([journey("Check", [loop, loop, loop])]);
  expect(result.screens).toHaveLength(1);
  expect(fixtureAt(result.screens, 0).incoming).toHaveLength(0);
  expect(fixtureAt(fixtureAt(result.screens, 0).outgoing, 0).visits.map((v) => v.index)).toEqual([
    0, 1, 2,
  ]);
  expect(result.routes).toBe(1);
});

let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
async function gallery(cases: FlowCase[]) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const onReview = vi.fn();
  const onTrace = vi.fn();
  async function show(rows: FlowCase[]) {
    await act(async () =>
      root!.render(<ScreenAtlas cases={rows} onReview={onReview} onTrace={onTrace} />),
    );
  }
  await show(cases);
  return { show, onTrace, onReview };
}
async function click(selector: string) {
  const button = document.querySelector<HTMLButtonElement>(selector);
  if (!button) throw Error("Missing control " + selector);
  await act(async () => button.click());
}
const label = (text: string) => 'button[aria-label="' + text + '"]';
const viewer = () => document.querySelector<HTMLImageElement>('[data-slot="atlas-viewer"] img');

it("opens the exact test step for each captured visit and removes stale evidence on run change", async () => {
  const first = journey("Write", [{ ...step, frame: shot }]);
  const other = journey("Read", [
    { ...step, status: "planned" },
    { ...step, frame: second },
  ]);
  const { onTrace, onReview, show } = await gallery([first, other]);
  expect(viewer()?.src).toBe(shot);
  await click(label("Next capture"));
  expect(viewer()?.src).toBe(second);
  await click('[data-slot="atlas-caption"] button');
  expect(onReview).toHaveBeenCalledWith(other, 1);
  await click(label("Previous capture"));
  expect(viewer()?.src).toBe(shot);
  await click('[data-slot="atlas-action"]');
  await click(label("Trace Read, step 1"));
  expect(onTrace).toHaveBeenCalledWith(other, 0);
  expect(document.querySelector(label("Review Read, step 1"))).toBeNull();
  await click(label("Review Read, step 2"));
  expect(onReview).toHaveBeenLastCalledWith(other, 1);
  await show([journey("Older", [step])]);
  expect(document.querySelector("img")).toBeNull();
  expect(document.querySelectorAll('[data-slot="atlas-sketch"]')).toHaveLength(2);
});

it("opens a neighbouring screen outside the current filter and recovers from empty results", async () => {
  await gallery([journey("Write", [{ ...step, frame: shot }])]);
  const filter = document.querySelector("select")!;
  async function choose(value: string) {
    await act(async () => {
      filter.value = value;
      filter.dispatchEvent(new Event("change", { bubbles: true }));
    });
  }
  await choose("issues");
  expect(document.body.textContent).toContain("No screens match");
  await click('[data-slot="atlas-empty"] button');
  expect(filter.value).toBe("all");
  await choose("captures");
  expect(document.querySelectorAll('[data-slot="atlas-tile"]')).toHaveLength(1);
  await click(label("Go to Home"));
  expect(filter.value).toBe("all");
  expect(document.querySelector('[data-slot="atlas-inspector"] h2')?.textContent).toBe("Home");
  await click(label("Go to Editor"));
  expect(viewer()?.src).toBe(shot);
});

it("bounds a large gallery, navigates across page boundaries, and prioritizes a late failure", async () => {
  const long = journey(
    "Long path",
    Array.from({ length: 130 }, (_, i) => ({
      ...step,
      from: "State " + i,
      to: "State " + (i + 1),
    })),
  );
  const { show, onReview } = await gallery([long]);
  const tiles = () => document.querySelectorAll('[data-slot="atlas-tile"]');
  expect(tiles()).toHaveLength(48);
  await click(label("State 47, Reached"));
  await click(label("Go to State 48"));
  expect(fixtureAt(tiles(), 0).textContent).toContain("State 48");
  await click('[data-slot="atlas-pages"] button:last-child');
  expect(tiles()).toHaveLength(35);
  await click('[data-slot="atlas-pages"] button:first-child');
  expect(fixtureAt(tiles(), 0).textContent).toContain("State 48");

  const common = Array.from({ length: 799 }, (_, i) => journey("Run " + i, [step]));
  const failed = journey("Failure", [{ ...step, status: "failed" }]);
  await show([...common, failed]);
  expect(document.querySelectorAll('[data-slot="atlas-visit"]')).toHaveLength(8);
  await click(label("Review Failure, step 1"));
  expect(onReview).toHaveBeenCalledWith(failed, 0);
  await click('[data-slot="atlas-more"]');
  expect(document.querySelectorAll('[data-slot="atlas-visit"]')).toHaveLength(16);
});

async function key(target: Element, name: string) {
  await act(async () => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    );
  });
}
it("orders dated captures by newest run, bounds the strip and follows it with the keyboard", async () => {
  const rows = Array.from({ length: 9 }, (_, i) => ({
    ...journey("Visit " + i, [{ ...step, frame: i === 8 ? second : shot }]),
    finishedAt: 2000 * (i + 1),
  }));
  const { onReview, show } = await gallery(rows);
  const strip = () => document.querySelectorAll('[data-slot="atlas-filmstrip"] button');
  expect(viewer()?.src).toBe(second);
  expect(strip()).toHaveLength(5);
  expect(document.querySelector('[data-slot="atlas-caption"] time')?.getAttribute("datetime")).toBe(
    new Date(18000).toISOString(),
  );
  await key(fixtureAt(strip(), 0), "End");
  expect(viewer()?.src).toBe(shot);
  expect(document.activeElement).toBe(fixtureAt(strip(), 4));
  await click('[data-slot="atlas-caption"] button');
  expect(onReview).toHaveBeenLastCalledWith(rows[0], 0);
  await key(fixtureAt(strip(), 4), "ArrowRight");
  expect(document.activeElement).toBe(fixtureAt(strip(), 0));
  expect(viewer()?.src).toBe(second);
  await click('[data-slot="atlas-filmstrip"] button:nth-child(2)');
  await show(rows.slice(-3));
  expect(viewer()?.src).toBe(second);
  expect(strip()).toHaveLength(3);
});
it("browses screens across pages with a single tab stop and resizes the cards", async () => {
  await gallery([
    journey(
      "Explore",
      Array.from({ length: 52 }, (_, i) => ({ ...step, from: "Home", to: "Destination " + i })),
    ),
  ]);
  const tiles = () => document.querySelectorAll('[data-slot="atlas-tile"]');
  await click(label("Large screen cards"));
  expect(document.querySelector('[data-slot="atlas-grid"]')?.getAttribute("data-large")).toBe(
    "true",
  );
  await key(fixtureAt(tiles(), 0), "End");
  expect(document.activeElement).toBe(fixtureAt(tiles(), 4));
  expect(document.querySelector('[data-slot="atlas-inspector"] h2')?.textContent).toBe(
    "Destination 51",
  );
  await key(document.activeElement!, "ArrowLeft");
  expect(document.activeElement).toBe(fixtureAt(tiles(), 3));
  await key(document.activeElement!, "Home");
  expect(document.activeElement).toBe(fixtureAt(tiles(), 0));
  expect(Array.from(tiles()).filter((x) => x.getAttribute("tabindex") === "0")).toHaveLength(1);
});
