/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Input } from "./input";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderInput(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Input", () => {
  it("renders an input element with the shared data slot", async () => {
    const host = await renderInput(<Input aria-label="Email" />);
    const input = host.querySelector("input");
    expect(input).not.toBeNull();
    expect(input?.dataset.slot).toBe("input");
    expect(input?.getAttribute("aria-label")).toBe("Email");
  });

  it("passes through type, placeholder, and name", async () => {
    const host = await renderInput(<Input type="password" name="secret" placeholder="Password" />);
    const input = host.querySelector("input")!;
    expect(input.type).toBe("password");
    expect(input.name).toBe("secret");
    expect(input.placeholder).toBe("Password");
  });

  it("reports edits through onChange", async () => {
    const onChange = vi.fn();
    const host = await renderInput(<Input defaultValue="" onChange={onChange} />);
    const input = host.querySelector("input")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(input, "shop.example");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalled();
    expect(input.value).toBe("shop.example");
  });

  it("renders disabled state as a real disabled control", async () => {
    const host = await renderInput(<Input disabled defaultValue="locked" />);
    const input = host.querySelector("input")!;
    expect(input.disabled).toBe(true);
    expect(input.className).toContain("disabled:opacity-50");
  });

  it("carries aria-invalid for invalid entry", async () => {
    const host = await renderInput(<Input aria-invalid={true} defaultValue="bad" />);
    const input = host.querySelector("input")!;
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(input.className).toContain("aria-invalid:border-destructive");
  });

  it("merges a caller className", async () => {
    const host = await renderInput(<Input className="font-mono" />);
    expect(host.querySelector("input")!.className).toContain("font-mono");
  });
});
