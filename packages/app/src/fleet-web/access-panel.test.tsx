import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fleetAudit,
  revokeFleetSessions,
  type FleetSession,
  type FleetAuditEntry,
} from "@relay/client/fleet-web";
import { AccessSummary, AuditLog, WorkspaceSwitch } from "./access-panel";
vi.mock("@relay/client/fleet-web", () => ({ fleetAudit: vi.fn(), revokeFleetSessions: vi.fn() }));
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const member = "oidc-" + "a".repeat(64);
const entry: FleetAuditEntry = {
  id: 9,
  at: 10000,
  action: "login",
  outcome: "allowed",
  actor: member,
  provider: "google",
  self: false,
};
let root: Root, client: QueryClient;
const session: FleetSession = {
  workspace: "Western lab",
  permissions: ["audit", "revoke"],
  csrf: "one-session",
  persistent: true,
  local: false,
  user: { role: "admin", name: "Alice", provider: "google" },
  providers: [{ id: "google", label: "Workspace" }],
};
async function mount(overrides: Partial<FleetSession> = {}) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const current = { ...session, ...overrides };
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <WorkspaceSwitch session={current} />
        <AccessSummary session={current} />
        <AuditLog session={current} />
      </QueryClientProvider>,
    ),
  );
}
function button(label: string) {
  const found = [...document.querySelectorAll("button")].find(
    (node) => (node.getAttribute("aria-label") ?? node.textContent?.trim()) === label,
  );
  if (!found) throw Error("Missing button " + label);
  return found;
}
async function click(label: string | HTMLElement) {
  const target = typeof label === "string" ? button(label) : label;
  await act(async () => target.click());
  await wait();
}
async function wait(delay = 20) {
  await act(async () => {
    await new Promise<void>((resolve) => setTimeout(resolve, delay));
  });
}
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  vi.resetAllMocks();
  document.body.replaceChildren();
});
it("shows only authenticated HTTPS workspace links and discloses exactly the current grants", async () => {
  await mount({
    permissions: ["assign"],
    workspaces: [
      { workspace: session.workspace, origin: "https://qa.example.test" },
      { workspace: "East", origin: "https://east.example.test" },
      { workspace: "Insecure", origin: "http://other.example.test" },
      { workspace: "Invalid", origin: "https://qa.example.test/not-a-workspace" },
    ],
  });
  expect(document.body.textContent).toContain("Assign owners");
  expect(document.body.textContent).not.toContain("Audit log");
  await click("Switch workspace · " + session.workspace);
  expect([...document.querySelectorAll("a")].map((a) => a.href)).toEqual([
    "https://east.example.test/",
  ]);
  expect(document.querySelector("[aria-current='page']")?.textContent).toContain("Western lab");
  expect(fleetAudit).not.toHaveBeenCalled();
});

it("loads the audit journal on demand, pages with a cursor and scopes search to the clicked account", async () => {
  vi.mocked(fleetAudit).mockImplementation(async ({ before, q, outcome }) =>
    before
      ? { entries: [{ ...entry, action: "rerun", id: 8 }] }
      : q || outcome
        ? { entries: [] }
        : { entries: [entry], next: 9 },
  );
  await mount({ permissions: ["audit"] });
  expect(fleetAudit).not.toHaveBeenCalled();
  await click("Audit log");
  expect(document.body.textContent).toContain("Sign in");
  await click("Show older activity");
  expect(fleetAudit).toHaveBeenLastCalledWith({ q: "", outcome: "", before: 9 });
  expect(document.body.textContent).toContain("Rerun tests");
  await click(document.querySelector<HTMLElement>("li summary")!);
  expect(document.querySelector("[aria-label='Audit entries']")?.textContent).not.toContain(
    "Revoke sessions",
  );
  await click("Filter by account");
  await wait(260);
  await wait();
  expect(fleetAudit).toHaveBeenLastCalledWith({ q: member, outcome: "", before: undefined });
  expect(document.body.textContent).toContain("No matching activity.");
  await click("Denied");
  expect(fleetAudit).toHaveBeenLastCalledWith({ q: member, outcome: "denied", before: undefined });
  await click("Clear filters");
  await wait(260);
  await wait();
  expect(document.body.textContent).toContain("Sign in");
});

it("only offers another account for revocation, requires confirmation and reports the returned count", async () => {
  vi.mocked(fleetAudit).mockResolvedValue({
    entries: [entry, { ...entry, id: 8, self: true, actor: "oidc-" + "f".repeat(64) }],
  });
  vi.mocked(revokeFleetSessions).mockResolvedValue({ ok: true, revoked: 2 });
  await mount();
  await click("Audit log");
  const rows = document.querySelectorAll<HTMLElement>("li summary");
  expect(rows).toHaveLength(2);
  await click(rows[1]!);
  expect(rows[1]!.parentElement!.textContent).not.toContain("Revoke sessions");
  await click(rows[0]!);
  const control = rows[0]!.parentElement!.querySelectorAll("button")[1]!;
  await click(control);
  expect(revokeFleetSessions).not.toHaveBeenCalled();
  await click("Revoke all sessions");
  expect(revokeFleetSessions).toHaveBeenCalledExactlyOnceWith("one-session", member);
  expect(document.body.textContent).toContain("2 sessions revoked.");
});
