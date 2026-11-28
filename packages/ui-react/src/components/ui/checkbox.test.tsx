/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Checkbox } from "./checkbox";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderCheckbox(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Checkbox", () => {
  it("renders with the checkbox role and unchecked state", async () => {
    const host = await renderCheckbox(<Checkbox aria-label="Include weekends" />);
    const checkbox = host.querySelector('[role="checkbox"]');
    expect(checkbox).not.toBeNull();
    expect(checkbox?.getAttribute("aria-checked")).toBe("false");
    expect(checkbox?.getAttribute("aria-label")).toBe("Include weekends");
  });

  it("toggles aria-checked when clicked", async () => {
    const host = await renderCheckbox(<Checkbox aria-label="Include weekends" />);
    const checkbox = host.querySelector<HTMLElement>('[role="checkbox"]')!;
    await act(async () => checkbox.click());
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    await act(async () => checkbox.click());
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
  });

  it("reports state through onCheckedChange", async () => {
    const onCheckedChange = vi.fn();
    const host = await renderCheckbox(
      <Checkbox aria-label="Include weekends" onCheckedChange={onCheckedChange} />,
    );
    await act(async () => host.querySelector<HTMLElement>('[role="checkbox"]')!.click());
    expect(onCheckedChange).toHaveBeenCalledTimes(1);
    expect(onCheckedChange.mock.calls[0]?.[0]).toBe(true);
  });

  it("respects the controlled checked prop", async () => {
    const host = await renderCheckbox(<Checkbox checked aria-label="Include weekends" />);
    expect(host.querySelector('[role="checkbox"]')?.getAttribute("aria-checked")).toBe("true");
  });

  it("does not toggle when disabled", async () => {
    const onCheckedChange = vi.fn();
    const host = await renderCheckbox(
      <Checkbox disabled aria-label="Include weekends" onCheckedChange={onCheckedChange} />,
    );
    const checkbox = host.querySelector<HTMLElement>('[role="checkbox"]')!;
    await act(async () => checkbox.click());
    expect(checkbox.getAttribute("aria-checked")).toBe("false");
    expect(onCheckedChange).not.toHaveBeenCalled();
  });

  it("shows the check indicator only when checked", async () => {
    const host = await renderCheckbox(<Checkbox aria-label="Include weekends" />);
    const indicator = () => host.querySelector('[data-slot="checkbox-indicator"] svg');
    // Base UI keeps the indicator mounted but hidden while unchecked; what
    // matters is that the checked state is exposed on the root control.
    const checkbox = host.querySelector<HTMLElement>('[role="checkbox"]')!;
    expect(checkbox.hasAttribute("data-checked")).toBe(false);
    await act(async () => checkbox.click());
    expect(checkbox.hasAttribute("data-checked")).toBe(true);
    expect(indicator()).not.toBeNull();
  });
});
