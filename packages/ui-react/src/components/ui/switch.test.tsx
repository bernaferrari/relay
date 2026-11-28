/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Switch } from "./switch";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderSwitch(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Switch", () => {
  it("renders with the switch role and unchecked state", async () => {
    const host = await renderSwitch(<Switch aria-label="Daily schedule" />);
    const control = host.querySelector('[role="switch"]');
    expect(control).not.toBeNull();
    expect(control?.getAttribute("aria-checked")).toBe("false");
    expect(control?.getAttribute("aria-label")).toBe("Daily schedule");
  });

  it("toggles aria-checked when clicked", async () => {
    const host = await renderSwitch(<Switch aria-label="Daily schedule" />);
    const control = host.querySelector<HTMLElement>('[role="switch"]')!;
    await act(async () => control.click());
    expect(control.getAttribute("aria-checked")).toBe("true");
    await act(async () => control.click());
    expect(control.getAttribute("aria-checked")).toBe("false");
  });

  it("reports state through onCheckedChange", async () => {
    const onCheckedChange = vi.fn();
    const host = await renderSwitch(
      <Switch aria-label="Daily schedule" onCheckedChange={onCheckedChange} />,
    );
    await act(async () => host.querySelector<HTMLElement>('[role="switch"]')!.click());
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });

  it("exposes the size variant as a data attribute", async () => {
    const host = await renderSwitch(
      <>
        <Switch aria-label="a" />
        <Switch aria-label="b" size="sm" />
      </>,
    );
    const [standard, small] = [...host.querySelectorAll<HTMLElement>('[role="switch"]')];
    expect(standard.dataset.size).toBe("default");
    expect(small.dataset.size).toBe("sm");
  });

  it("does not toggle when disabled", async () => {
    const onCheckedChange = vi.fn();
    const host = await renderSwitch(
      <Switch disabled aria-label="Daily schedule" onCheckedChange={onCheckedChange} />,
    );
    const control = host.querySelector<HTMLElement>('[role="switch"]')!;
    await act(async () => control.click());
    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});
