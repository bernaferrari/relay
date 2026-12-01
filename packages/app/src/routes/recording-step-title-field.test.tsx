/** @jsxImportSource react */
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { AuthoringRecordingEdit } from "@relay/protocol";
import { RecordingReviewInspector, RecordingStepTitleField } from "./recording-review-inspector";
import type { ReviewAction } from "./recording-review-presentation";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
let root: Root | undefined;
afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
});

const step = { id: "tap-1", intent: "Open the cart" };

async function renderField() {
  const onEdit = vi.fn<(edit: AuthoringRecordingEdit) => void>();
  const onMove = vi.fn<(offset: -1 | 1) => void>();
  function Harness() {
    const [value, setValue] = useState(step.intent);
    return (
      <RecordingStepTitleField
        action={step}
        value={value}
        onChange={setValue}
        canEdit
        onEdit={onEdit}
        onMove={onMove}
      />
    );
  }
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root!.render(<Harness />));
  const input = host.querySelector<HTMLInputElement>("#review-action-intent")!;
  await act(async () => input.focus());
  return { input, onEdit, onMove };
}

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(input: HTMLInputElement, key: string, init: KeyboardEventInit = {}) {
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init }));
  });
}

it("keeps a new name when you leave the field, and only when it changed", async () => {
  const { input, onEdit } = await renderField();
  await act(async () => input.blur());
  expect(onEdit).not.toHaveBeenCalled();
  await act(async () => input.focus());
  await type(input, "  Open the basket  ");
  await act(async () => input.blur());
  expect(onEdit).toHaveBeenCalledWith({
    kind: "rename",
    actionId: "tap-1",
    intent: "Open the basket",
  });
});

it("puts the saved name back on Escape or when the field is left empty", async () => {
  const { input, onEdit } = await renderField();
  await type(input, "Something else");
  await press(input, "Escape");
  expect(input.value).toBe("Open the cart");
  await type(input, "   ");
  await act(async () => input.blur());
  expect(input.value).toBe("Open the cart");
  expect(onEdit).not.toHaveBeenCalled();
});

it("moves the step with Option and the arrow keys", async () => {
  const { input, onMove } = await renderField();
  await press(input, "ArrowUp", { altKey: true });
  await press(input, "ArrowDown", { altKey: true });
  await press(input, "ArrowDown");
  expect(onMove.mock.calls).toEqual([[-1], [1]]);
});

it("opens nothing under a healthy step, and offers a new target when its tap failed", async () => {
  const action = {
    id: "tap-1",
    intent: "Open the cart",
    stepCount: 1,
    kind: "tap",
    evidence: [],
    captureProof: "relay-controlled",
  } as unknown as ReviewAction;
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const render = (failed: boolean) =>
    act(async () =>
      root!.render(
        <RecordingReviewInspector
          selectedActions={[action]}
          selectedAction={action}
          canEdit
          selectionIsContiguous
          failed={failed}
          onEdit={() => {}}
          target={{ controls: [], previewUrl: null, onTry: vi.fn(), onKeep: vi.fn() }}
        />,
      ),
    );
  await render(false);
  expect(host.innerHTML).toBe("");
  await render(true);
  expect(host.textContent).toContain("This tap didn’t work when the test ran.");
  expect(
    [...host.querySelectorAll("button")].some(
      (item) => item.textContent?.trim() === "Tap something else",
    ),
  ).toBe(true);
});
