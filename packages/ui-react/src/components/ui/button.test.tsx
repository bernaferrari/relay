/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Button } from "./button";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderButton(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Button", () => {
  it("renders a native button with the shared data slot", async () => {
    const host = await renderButton(<Button>Save changes</Button>);
    const button = host.querySelector("button");
    expect(button).not.toBeNull();
    expect(button?.dataset.slot).toBe("button");
    expect(button?.textContent).toBe("Save changes");
  });

  it("applies the default variant styling", async () => {
    const host = await renderButton(<Button>Continue</Button>);
    const button = host.querySelector("button")!;
    expect(button.className).toContain("bg-primary");
    expect(button.className).toContain("text-primary-foreground");
  });

  it("applies variant-specific styling", async () => {
    const host = await renderButton(
      <>
        <Button variant="destructive">Delete</Button>
        <Button variant="outline">Cancel</Button>
        <Button variant="soft">Invite</Button>
        <Button variant="ghost">More</Button>
      </>,
    );
    const [destructive, outline, soft, ghost] = [...host.querySelectorAll("button")];
    expect(destructive.className).toContain("bg-destructive");
    expect(outline.className).toContain("border-border");
    expect(soft.className).toContain("text-primary");
    expect(ghost.className).toContain("hover:bg-muted");
  });

  it("applies size variants including icon sizes", async () => {
    const host = await renderButton(
      <>
        <Button size="xs">Small</Button>
        <Button size="icon" aria-label="Close">
          ×
        </Button>
      </>,
    );
    const [small, icon] = [...host.querySelectorAll("button")];
    expect(small.className).toContain("h-6");
    expect(icon.className).toContain("size-8");
    expect(icon.getAttribute("aria-label")).toBe("Close");
  });

  it("merges a caller className over the variant", async () => {
    const host = await renderButton(<Button className="bg-muted">Muted</Button>);
    const button = host.querySelector("button")!;
    // `cn` runs tailwind-merge, so the caller's background wins over the variant's.
    expect(button.className).toContain("bg-muted");
    expect(button.className).not.toContain("bg-primary ");
  });

  it("fires click handlers when activated", async () => {
    const onClick = vi.fn();
    const host = await renderButton(<Button onClick={onClick}>Run</Button>);
    await act(async () => host.querySelector("button")!.click());
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not fire click handlers when disabled", async () => {
    const onClick = vi.fn();
    const host = await renderButton(
      <Button disabled onClick={onClick}>
        Run
      </Button>,
    );
    const button = host.querySelector("button")!;
    expect(button.disabled).toBe(true);
    expect(button.className).toContain("disabled:opacity-50");
    await act(async () => button.click());
    expect(onClick).not.toHaveBeenCalled();
  });

  it("passes through type and aria attributes", async () => {
    const host = await renderButton(
      <Button type="submit" aria-invalid={true}>
        Submit
      </Button>,
    );
    const button = host.querySelector("button")!;
    expect(button.type).toBe("submit");
    expect(button.getAttribute("aria-invalid")).toBe("true");
  });

  it("composes onto another element through the render prop", async () => {
    const host = await renderButton(
      // nativeButton=false is the documented pattern when the rendered element
      // is not a real <button>, so the control keeps link semantics.
      <Button render={<a href="/settings" />} nativeButton={false}>
        Settings
      </Button>,
    );
    const anchor = host.querySelector("a");
    expect(anchor).not.toBeNull();
    expect(host.querySelector("button")).toBeNull();
    expect(anchor?.getAttribute("href")).toBe("/settings");
    expect(anchor?.className).toContain("bg-primary");
    expect(anchor?.textContent).toBe("Settings");
  });
});
