import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { FleetJob, FleetWorker } from "@relay/protocol/fleet";
import { FleetForecast } from "./fleet-forecast";

const now = 1_800_000_000_000;
const run: FleetJob = {
  id: "schedule",
  target: "macOS",
  digest: "1".repeat(64),
  createdAt: now,
  deadline: now + 10_800_000,
  machines: 5,
  reserveMs: 600_000,
  status: "queued",
  learnedTests: 750,
  tests: 800,
  shards: Array.from({ length: 40 }, (_, i) => ({
    index: i + 1,
    state: "queued",
    tests: 20,
    updatedAt: now,
    estimateMs: 1_220_000,
  })),
};
const workers: FleetWorker[] = Array.from({ length: 5 }, (_, i) => ({
  id: "mac-" + i,
  targets: ["macOS"],
  online: true,
  seenAt: now,
  draining: false,
}));
const view = (pool = workers, job = run) =>
  renderToStaticMarkup(<FleetForecast job={job} workers={pool} now={now} />);

it("separates measured coverage and usable slack from the planned reserve", () => {
  const html = view();
  expect(html).toContain('aria-label="Run forecast"');
  expect(html).toContain("On track");
  expect(html).toContain("History for 750 of 800 tests");
  expect(html).toContain("7m 20s spare after reserve");
  expect(html).toContain(new Date(now + 9_760_000).toISOString());
  expect(html).not.toContain("online");
});

it("recommends only useful capacity and hides unavailable finish times", () => {
  expect(view(workers.slice(1))).toContain(
    "Bring 1 more compatible worker online to protect the reserve.",
  );
  expect(view(workers.slice(1))).toContain("23m 20s past deadline");
  expect(view(workers, { ...run, deadline: now + 10_000_000 })).toContain("6m of reserve needed");
  expect(view([], run)).toContain("Waiting for capacity");
  expect(view([], run)).not.toContain("<time");
  const impossible = view(workers, { ...run, deadline: now + 1000 });
  expect(impossible).toContain("Likely to miss deadline");
  expect(impossible).toContain("Allow a longer window");
  expect(impossible).not.toContain("online");
});

it("omits finished and legacy runs with unknown estimates", () => {
  expect(view(workers, { ...run, status: "passed" })).toBe("");
  expect(view(workers, { ...run, machines: undefined })).toBe("");
});
