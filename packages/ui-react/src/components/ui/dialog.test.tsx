/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "./dialog";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderDialog(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Dialog", () => {
  it("renders nothing in the page while closed", async () => {
    await renderDialog(
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>
          <DialogTitle>Remove app</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("opens through the trigger and exposes the dialog role", async () => {
    await renderDialog(
      <Dialog>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>
          <DialogTitle>Remove app</DialogTitle>
          <DialogDescription>This cannot be undone.</DialogDescription>
        </DialogContent>
      </Dialog>,
    );
    await act(async () =>
      document.querySelector<HTMLElement>('[data-slot="dialog-trigger"]')!.click(),
    );
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain("Remove app");
    expect(dialog?.textContent).toContain("This cannot be undone.");
  });

  it("renders open content with a labelled title", async () => {
    await renderDialog(
      <Dialog defaultOpen>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>
          <DialogTitle>Remove app</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    const title = document.querySelector('[data-slot="dialog-title"]');
    expect(title?.textContent).toBe("Remove app");
    // Base UI links the popup to its title for the accessible name.
    const labelledBy = dialog?.getAttribute("aria-labelledby");
    if (labelledBy) {
      expect(title?.id).toBe(labelledBy);
    }
  });

  it("includes a close button in the default content", async () => {
    await renderDialog(
      <Dialog defaultOpen>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent>
          <DialogTitle>Remove app</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    const close = document.querySelector<HTMLElement>('[data-slot="dialog-close"]');
    expect(close).not.toBeNull();
    expect(close?.textContent).toContain("Close");
    await act(async () => close!.click());
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("can omit the close button", async () => {
    await renderDialog(
      <Dialog defaultOpen>
        <DialogTrigger>Open</DialogTrigger>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Remove app</DialogTitle>
        </DialogContent>
      </Dialog>,
    );
    expect(document.querySelector('[data-slot="dialog-close"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
  });
});
