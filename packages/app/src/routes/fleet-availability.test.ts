import { expect, it } from "vitest";
import { availableTogether, fleetCapacity, type FleetWorker } from "@relay/protocol";
import { defaults } from "@relay/protocol/desktop-suite";

const mac = (
  id: string,
  resources: string[] = [],
  extra: Partial<FleetWorker> = {},
): FleetWorker => ({
  id,
  online: true,
  draining: false,
  seenAt: 1,
  targets: ["desktop"],
  resources,
  ...extra,
});

it("selects a feasible set when test accounts and phones overlap", () => {
  const workers = [
    mac("a", ["account", "phone"]),
    mac("b", ["account"]),
    mac("c", ["phone"]),
    mac("d"),
  ];
  const expected = {
    eligible: 4,
    ready: 4,
    selected: ["d", "b", "c"],
    shared: ["account", "phone"],
  };
  expect(availableTogether(workers, "desktop")).toEqual(expected);
  expect(availableTogether([...workers].reverse(), "desktop")).toEqual(expected);
  expect(availableTogether(workers, "web").selected).toEqual([]);
});
it("honors busy and quarantined resources across different targets and disconnected workers", () => {
  const workers = [
    mac("a", ["phone"], {
      online: false,
      jobId: "stopped",
      quarantined: true,
      targets: ["mobile"],
    }),
    mac("b", ["phone"]),
    mac("c", ["desk"]),
    mac("d", ["desk"], { targets: ["web"], jobId: "busy" }),
    mac("e", [], { draining: true }),
    mac("f", [], { mismatch: true }),
    mac("g", [], { online: false }),
    mac("h"),
  ];
  expect(availableTogether(workers, "desktop")).toEqual({
    eligible: 6,
    ready: 1,
    selected: ["h"],
    shared: [],
  });
});
it("never models a test receiver as independently available to every Mac", () => {
  const workers = Array.from({ length: 128 }, (_, i) => mac("worker-" + i, ["phone"]));
  expect(availableTogether(workers).selected).toHaveLength(1);
  expect(availableTogether(workers).shared).toEqual(["phone"]);
  expect(availableTogether([]).selected).toEqual([]);
});

it("keeps the planned partition during an outage", () => {
  const suite = { ...defaults, minimumTests: 800, target: "desktop" };
  const workers = Array.from({ length: 5 }, (_, i) => mac("mac-" + i));
  const full = fleetCapacity(workers, suite, 5);
  expect(full.current?.fits).toBe(true);
  expect(full.oneOffline?.fits).toBe(false);
  expect(fleetCapacity(workers.slice(0, 4), suite, 5).current).toEqual(full.oneOffline);
  const limited = fleetCapacity(
    workers.map((w) => ({ ...w, resources: ["phone"] })),
    suite,
    5,
  );
  expect(limited.slots).toBe(1);
  expect(limited.current?.shards).toBe(40);
  expect(limited.oneOffline?.needed).toBeNull();
});
