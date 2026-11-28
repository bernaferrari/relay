/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Badge } from "./badge";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderBadge(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Badge", () => {
  it("renders a span with the badge copy", async () => {
    const host = await renderBadge(<Badge>Stable</Badge>);
    const badge = host.querySelector("span");
    expect(badge).not.toBeNull();
    expect(badge?.textContent).toBe("Stable");
  });

  it("applies the default variant styling", async () => {
    const host = await renderBadge(<Badge>Default</Badge>);
    const badge = host.querySelector("span")!;
    expect(badge.className).toContain("bg-primary");
    expect(badge.className).toContain("text-primary-foreground");
  });

  it("applies variant-specific styling", async () => {
    const host = await renderBadge(
      <>
        <Badge variant="destructive">Flaky</Badge>
        <Badge variant="outline">Draft</Badge>
        <Badge variant="secondary">Beta</Badge>
      </>,
    );
    const [destructive, outline, secondary] = [...host.querySelectorAll("span")];
    expect(destructive.className).toContain("text-destructive");
    expect(outline.className).toContain("border-border");
    expect(secondary.className).toContain("bg-secondary");
  });

  it("merges a caller className", async () => {
    const host = await renderBadge(<Badge className="uppercase">Tagged</Badge>);
    expect(host.querySelector("span")!.className).toContain("uppercase");
  });

  it("composes onto another element through the render prop", async () => {
    const host = await renderBadge(<Badge render={<a href="/runs/1" />}>3 failures</Badge>);
    const anchor = host.querySelector("a");
    expect(anchor).not.toBeNull();
    expect(anchor?.getAttribute("href")).toBe("/runs/1");
    expect(anchor?.textContent).toBe("3 failures");
    expect(anchor?.className).toContain("bg-primary");
  });
});
