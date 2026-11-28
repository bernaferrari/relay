/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "./card";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderCard(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Card", () => {
  it("renders the composed surface structure", async () => {
    const host = await renderCard(
      <Card>
        <CardHeader>
          <CardTitle>Runs this week</CardTitle>
          <CardDescription>Across every app</CardDescription>
          <CardAction>
            <button type="button">More</button>
          </CardAction>
        </CardHeader>
        <CardContent>128 runs</CardContent>
        <CardFooter>Updated just now</CardFooter>
      </Card>,
    );
    expect(host.querySelector('[data-slot="card"]')).not.toBeNull();
    expect(host.querySelector('[data-slot="card-header"]')).not.toBeNull();
    expect(host.querySelector('[data-slot="card-title"]')?.textContent).toBe("Runs this week");
    expect(host.querySelector('[data-slot="card-description"]')?.textContent).toBe(
      "Across every app",
    );
    expect(host.querySelector('[data-slot="card-action"]')?.textContent).toContain("More");
    expect(host.querySelector('[data-slot="card-content"]')?.textContent).toBe("128 runs");
    expect(host.querySelector('[data-slot="card-footer"]')?.textContent).toBe("Updated just now");
  });

  it("exposes the size as a data attribute for density variants", async () => {
    const host = await renderCard(
      <>
        <Card>standard</Card>
        <Card size="sm">compact</Card>
      </>,
    );
    const [standard, compact] = [...host.querySelectorAll<HTMLElement>('[data-slot="card"]')];
    expect(standard.dataset.size).toBe("default");
    expect(compact.dataset.size).toBe("sm");
  });

  it("reads as a surface with the card background", async () => {
    const host = await renderCard(<Card>surface</Card>);
    const card = host.querySelector<HTMLElement>('[data-slot="card"]')!;
    expect(card.className).toContain("bg-card");
    expect(card.className).toContain("rounded-xl");
  });

  it("merges a caller className", async () => {
    const host = await renderCard(<Card className="border-destructive">x</Card>);
    expect(host.querySelector<HTMLElement>('[data-slot="card"]')!.className).toContain(
      "border-destructive",
    );
  });
});
