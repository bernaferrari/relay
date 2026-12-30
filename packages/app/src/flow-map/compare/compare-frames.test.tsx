/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { LoadFrame } from "../frames";
import { ReviewImages } from "./compare-frames";

let root: Root;
const frame = (date: string) => ({ source: "relay-run-frame://run/" + date, date });

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function button(text: string) {
  const control = [...document.querySelectorAll("button")].find((el) => el.textContent === text);
  if (!control) throw Error("Missing " + text);
  return control;
}
async function render() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const load = vi.fn(async () => new Blob(["test"], { type: "image/png" }));
  vi.spyOn(URL, "createObjectURL")
    .mockReturnValueOnce("blob:current")
    .mockReturnValueOnce("blob:previous");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <LoadFrame.Provider value={load}>
        <ReviewImages title="Open" selected={frame("now")} baseline={frame("before")} />
      </LoadFrame.Provider>,
    ),
  );
  return load;
}

async function imageReady(index: number, width: number) {
  const img = document.querySelectorAll<HTMLImageElement>('[data-slot="review-frame"] img')[index];
  if (!img) throw Error("Missing comparison image");
  Object.defineProperties(img, {
    naturalWidth: { value: width },
    naturalHeight: { value: 768 },
  });
  await act(async () => {
    img.dispatchEvent(new Event("load"));
  });
}

it("compares only decoded frames, reusing the exact two protected images", async () => {
  const load = await render();
  const trigger = button("Compare screenshots");
  await imageReady(0, 1024);
  expect(trigger.disabled).toBe(true);
  await imageReady(1, 1024);
  expect(trigger.disabled).toBe(false);
  await act(async () => trigger.click());
  expect(button("Wipe").getAttribute("aria-pressed")).toBe("true");
  expect(document.querySelector('[aria-label="Screenshot divider"]')).toBeTruthy();
  expect(document.querySelector('[alt="Selected screenshot"]')?.getAttribute("src")).toBe(
    "blob:current",
  );
  expect(document.querySelector('[alt="Baseline screenshot"]')?.getAttribute("src")).toBe(
    "blob:previous",
  );
  await act(async () => button("Baseline").click());
  expect(document.querySelector('[alt="Selected screenshot"]')).toBeNull();
  expect(load).toHaveBeenCalledTimes(2);
});

it("explains mismatched dimensions and retains individual inspection without a false diff", async () => {
  await render();
  await imageReady(0, 1024);
  await imageReady(1, 800);
  await act(async () => button("Compare screenshots").click());
  expect(button("Wipe").disabled).toBe(true);
  expect(button("Changes").disabled).toBe(true);
  expect(document.body.textContent).toContain("Different image sizes");
  expect(document.body.textContent).toContain("800 × 768");
  expect(document.body.textContent).toContain("1024 × 768");
  await act(async () => button("Baseline").click());
  await act(async () => button("Actual size").click());
  expect(
    document
      .querySelector<HTMLElement>('[data-slot="compare-layer"]')
      ?.style.getPropertyValue("--width"),
  ).toBe("800px");
});
