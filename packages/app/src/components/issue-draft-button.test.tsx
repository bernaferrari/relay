import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { IssueDraftButton } from "./issue-draft-button";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const integrations = vi.hoisted(() => ({
  list: vi.fn(async () => [
    { name: "GitHub", target: { provider: "github", destination: "acme/app" } },
  ]),
  links: vi.fn(async () => [
    { target: { provider: "github", destination: "acme/app" }, reference: "#136" },
  ]),
  refreshStatus: vi.fn(async () => ({ name: "closed", checkedAt: 1760000000000 })),
  deliver: vi.fn(async () => ({ reference: "#144", duplicate: false })),
}));
vi.mock("@tanstack/react-router", () => ({
  useRouteContext: () => ({ settingsService: { integrations } }),
}));

async function click(element: Element | undefined | null) {
  if (!(element instanceof HTMLElement)) throw new Error("Expected a control");
  await act(async () => {
    element.click();
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
function button(label: string) {
  return Array.from(document.querySelectorAll("button")).find((item) =>
    item.textContent?.includes(label),
  );
}

it("only sends the reviewed draft after explicit destination selection and confirmation", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const client = new QueryClient();
  try {
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <IssueDraftButton
            source={{
              kind: "run",
              report: {
                runId: "test-run",
                title: "Review cart",
                timeline: [],
                evidence: [],
                cause: "payment failed password=private",
              },
            }}
          />
        </QueryClientProvider>,
      ),
    );
    expect(integrations.list).not.toHaveBeenCalled();
    await click(button("Draft issue"));
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    expect(document.querySelector("textarea")?.value).toContain("password=[redacted]");
    expect(button("Create issue")).toBeUndefined();
    expect(integrations.links).toHaveBeenCalledWith({ kind: "run", id: "test-run" });
    expect(integrations.refreshStatus).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain("GitHub #136");
    await click(button("Refresh status"));
    expect(integrations.refreshStatus).toHaveBeenCalledWith({
      source: { kind: "run", id: "test-run" },
      target: { provider: "github", destination: "acme/app" },
      reference: "#136",
    });
    expect(document.body.textContent).toContain("closed");
    integrations.refreshStatus.mockRejectedValueOnce(new Error("private provider detail"));
    await click(button("Refresh status"));
    expect(document.body.textContent).toContain("Could not refresh GitHub #136");
    expect(document.body.textContent).toContain("closed");
    expect(document.body.textContent).not.toContain("private provider detail");
    expect(integrations.deliver).not.toHaveBeenCalled();
    await click(document.querySelector('[role="combobox"]'));
    const option = document.querySelector('[role="option"]');
    expect(option?.textContent).toContain("acme/app");
    await click(option);
    expect(integrations.deliver).not.toHaveBeenCalled();
    await click(button("Create issue in GitHub"));
    expect(integrations.deliver).toHaveBeenCalledOnce();
    expect(integrations.deliver).toHaveBeenCalledWith(
      expect.objectContaining({
        confirmation: "send-reviewed-draft",
        target: { provider: "github", destination: "acme/app" },
        source: { kind: "run", id: "test-run" },
        body: expect.stringContaining("[redacted]"),
      }),
    );
    expect(document.body.textContent).toContain("#144");
    expect(integrations.links).toHaveBeenCalledTimes(2);
    expect(button("Create issue")).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  }
});
