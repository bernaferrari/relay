/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";
import { Field, FieldDescription, FieldError, FieldLabel, FieldSet, FieldLegend } from "./field";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) act(() => root.unmount());
  document.body.replaceChildren();
});

async function renderField(jsx: React.ReactElement): Promise<HTMLElement> {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  roots.push(root);
  await act(async () => root.render(jsx));
  return host;
}

describe("Field", () => {
  it("groups the control with an explicit group role", async () => {
    const host = await renderField(
      <Field>
        <FieldLabel htmlFor="name">Name</FieldLabel>
        <input id="name" />
      </Field>,
    );
    const group = host.querySelector('[role="group"]');
    expect(group).not.toBeNull();
    expect(group?.getAttribute("data-orientation")).toBe("vertical");
    expect(host.querySelector('[data-slot="field-label"]')?.textContent).toBe("Name");
  });

  it("carries the orientation variant on the group", async () => {
    const host = await renderField(<Field orientation="horizontal">x</Field>);
    expect(host.querySelector('[role="group"]')?.getAttribute("data-orientation")).toBe(
      "horizontal",
    );
  });

  it("renders descriptions as muted helper copy", async () => {
    const host = await renderField(
      <Field>
        <FieldDescription>Shown on every receipt.</FieldDescription>
      </Field>,
    );
    const description = host.querySelector('[data-slot="field-description"]');
    expect(description?.textContent).toBe("Shown on every receipt.");
    expect((description as HTMLElement).className).toContain("text-muted-foreground");
  });

  it("renders a single error message inline with an alert role", async () => {
    const host = await renderField(
      <Field>
        <FieldError errors={[{ message: "Email must include an @ symbol" }]} />
      </Field>,
    );
    const error = host.querySelector('[data-slot="field-error"]');
    // The alert role announces the failure to assistive technology on render.
    expect(error?.getAttribute("role")).toBe("alert");
    expect(error?.textContent).toBe("Email must include an @ symbol");
    expect(error?.querySelector("ul")).toBeNull();
  });

  it("dedupes repeated error messages", async () => {
    const host = await renderField(
      <Field>
        <FieldError errors={[{ message: "Required" }, { message: "Required" }]} />
      </Field>,
    );
    const error = host.querySelector('[data-slot="field-error"]')!;
    expect(error.querySelectorAll("li")).toHaveLength(0);
    expect(error.textContent).toBe("Required");
  });

  it("lists distinct errors", async () => {
    const host = await renderField(
      <Field>
        <FieldError errors={[{ message: "Too short" }, { message: "Missing a number" }]} />
      </Field>,
    );
    const items = host.querySelectorAll('[data-slot="field-error"] li');
    expect(items).toHaveLength(2);
    expect(items[0]?.textContent).toBe("Too short");
    expect(items[1]?.textContent).toBe("Missing a number");
  });

  it("renders nothing when there is no error content", async () => {
    const host = await renderField(
      <Field>
        <FieldError errors={[]} />
      </Field>,
    );
    expect(host.querySelector('[data-slot="field-error"]')).toBeNull();
  });

  it("composes fieldset and legend for grouped controls", async () => {
    const host = await renderField(
      <FieldSet>
        <FieldLegend>Schedule</FieldLegend>
      </FieldSet>,
    );
    expect(host.querySelector("fieldset")).not.toBeNull();
    expect(host.querySelector("legend")?.textContent).toBe("Schedule");
  });
});
