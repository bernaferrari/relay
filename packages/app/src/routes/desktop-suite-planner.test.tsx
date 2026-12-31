/** @jsxImportSource react */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { currentE2ERunnerVersion, type E2EProject } from "@relay/protocol";
import {
  defaults,
  desktopCaseHash,
  desktopSelectionDigest,
  parseSuite,
} from "@relay/protocol/desktop-suite";
import { DesktopSuitePlanner } from "./desktop-suite-planner";

function testCase(id: string): E2EProject["tests"][number] {
  return {
    id,
    kind: "test",
    target: "macOS",
    agent: "default",
    disposition: "run",
    file: "tests/private.e2e.ts",
    title: "Private scenario",
    titlePath: ["Private scenario"],
  };
}
const project: E2EProject = {
  id: "project",
  name: "Private",
  path: "/private/workspace",
  configFile: "e2e.config.ts",
  harness: "e2e",
  version: currentE2ERunnerVersion,
  openedAt: 0,
  updatedAt: 0,
  tests: [testCase("a"), testCase("b")],
};

let root: Root;
afterEach(async () => {
  await act(async () => root?.unmount());
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function button(text: string) {
  const match = Array.from(document.querySelectorAll("button")).find(
    (b) => b.textContent?.trim() === text,
  );
  if (!match) throw Error("Missing " + text);
  return match;
}
async function input(label: string, value: string) {
  const field = Array.from(document.querySelectorAll("label"))
    .find((l) => l.textContent?.trim() === label)
    ?.querySelector("input");
  if (!field) throw Error("Missing " + label);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function open(project: E2EProject) {
  const downloads: string[] = [];
  const url = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:local-suite");
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push(this.download);
  });
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(<DesktopSuitePlanner project={project} />));
  await act(async () => button("Plan suite").click());
  const download = button("Download suite.json");
  return {
    downloads,
    url,
    download,
    async readDownload() {
      const count = downloads.length;
      await act(async () => download.click());
      expect(downloads).toHaveLength(count + 1);
      expect(downloads[count]).toBe("suite.json");
      const blob = url.mock.calls[count]![0] as Blob;
      expect(blob.type).toBe("application/json");
      return parseSuite(await blob.text());
    },
  };
}

it("exports exact coverage for 800 runnable Mac cases with zero workers, excluding setup and other targets", async () => {
  const tests = Array.from({ length: 800 }, (_, i) => testCase("secret-" + i));
  const { readDownload } = await open({
    ...project,
    tests: [
      { ...testCase("browser"), target: "web", disposition: "skip" },
      { ...testCase("setup"), kind: "setup" },
      ...tests,
    ],
  });
  expect(document.body.textContent).toContain("Require these exact 800 tests");
  await input("Macs to model", "0");
  expect(document.body.textContent).toContain("No Macs selected");
  const suite = await readDownload();
  expect(suite).toEqual({
    ...defaults,
    minimumTests: 800,
    selectionDigest: desktopSelectionDigest(
      "macOS",
      tests.map((t) => desktopCaseHash(t.id)),
    ),
  });
  expect(document.body.textContent).toContain("Download started");
  await act(async () => document.querySelector<HTMLElement>('[role="checkbox"]')!.click());
  expect(document.body.textContent).toContain("Only the minimum count of 800");
  expect(document.body.textContent).not.toContain("Download started");
  expect(await readDownload()).toEqual({ ...defaults, minimumTests: 800 });
});

it("prevents an invalid schedule from downloading and saves corrected values", async () => {
  const { download, readDownload, url } = await open(project);
  await input("Window (min)", "70");
  expect(document.body.textContent).toMatch(
    /Every 1h 10m across midnight\. 2[01] starts on .* from .* to .* UTC/,
  );
  await input("Window (min)", "300");
  expect(document.body.textContent).toContain("Every 5h across midnight");
  expect(download.disabled).toBe(false);
  await input("Window (min)", "4");
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/5 to 1440/);
  expect(download.disabled).toBe(true);
  await act(async () => download.click());
  expect(url).not.toHaveBeenCalled();
  await input("Window (min)", "120");
  await input("UTC offset (min)", "120");
  expect(download.disabled).toBe(true);
  await input("UTC offset (min)", "15");
  expect(document.body.textContent).toContain("12 windows daily from 00:15 UTC");
  expect(await readDownload()).toMatchObject({
    periodMinutes: 120,
    offsetMinutes: 15,
    minimumTests: 2,
  });
});

it.each([
  {
    reason: "skipped test",
    tests: [testCase("a"), { ...testCase("b"), disposition: "skip" as const }],
    message: /skipped/i,
  },
  {
    reason: "setup only",
    tests: [{ ...testCase("setup"), kind: "setup" }],
    message: /runnable test/i,
  },
  { reason: "duplicate identity", tests: [testCase("a"), testCase("a")], message: /refresh/i },
])("blocks the download for a target with $reason", async ({ tests, message }) => {
  const { download, url } = await open({ ...project, tests });
  expect(download.disabled).toBe(true);
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(message);
  await act(async () => download.click());
  expect(url).not.toHaveBeenCalled();
});

it("reports download errors and lets the user try again", async () => {
  const { url, download, downloads } = await open(project);
  url.mockImplementationOnce(() => {
    throw Error("simulated failure");
  });
  await act(async () => download.click());
  expect(downloads).toEqual([]);
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/download/i);
  await act(async () => download.click());
  expect(document.querySelector('[role="alert"]')).toBeNull();
  expect(downloads).toEqual(["suite.json"]);
});
