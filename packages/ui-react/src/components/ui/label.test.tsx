/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Input } from "./input";
import { Label } from "./label";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderLabel(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Label", () => {
  it("renders a label element with the shared data slot", async () => {
    const host = await renderLabel(<Label htmlFor="email">Email</Label>);
    const label = host.querySelector("label");
    expect(label).not.toBeNull();
    expect(label?.dataset.slot).toBe("label");
    expect(label?.textContent).toBe("Email");
  });

  it("wires htmlFor to the labeled control", async () => {
    const host = await renderLabel(
      <>
        <Label htmlFor="website">Website</Label>
        <Input id="website" />
      </>,
    );
    const label = host.querySelector("label")!;
    const input = host.querySelector("input")!;
    expect(label.htmlFor).toBe("website");
    expect(input.id).toBe("website");
    // The id/htmlFor pair is what exposes the accessible name to the control.
    expect(input.labels?.length).toBe(1);
    expect(input.labels?.[0]).toBe(label);
  });

  it("merges a caller className", async () => {
    const host = await renderLabel(<Label className="text-destructive">Required</Label>);
    expect(host.querySelector("label")!.className).toContain("text-destructive");
  });
});
