import assert from "node:assert/strict";
import test from "node:test";
import { preflightDevicePool, validateDevicePool } from "./device-pool.js";

const pool = {
  id: "phones",
  projectId: "project",
  name: "Phones",
  platform: "mixed" as const,
  deviceSerials: ["android-1", "ios-1", "missing"],
  createdAt: 1,
  updatedAt: 1,
};

test("reports connected, leased, and usable pool capacity without guessing", () => {
  const result = preflightDevicePool({
    pool,
    at: 100,
    devices: [
      {
        id: "a",
        serial: "android-1",
        name: "Pixel",
        platform: "android",
        kind: null,
        booted: true,
      },
      { id: "i", serial: "ios-1", name: "iPhone", platform: "ios", kind: null, booted: true },
    ],
    leases: [
      {
        id: "lease",
        projectId: "project",
        poolId: "phones",
        deviceSerial: "android-1",
        ownerId: "agent",
        status: "leased",
        leasedAt: 1,
        expiresAt: 1_000,
      },
    ],
  });

  assert.equal(result.ok, true);
  assert.deepEqual(result.capacity, { configured: 3, connected: 2, available: 1, leased: 1 });
  assert.equal(result.targets.find((target) => target.serial === "android-1")?.lease, "leased");
  assert.equal(result.targets.find((target) => target.serial === "missing")?.connected, false);
  assert.equal(result.checks.find((check) => check.id === "connected-targets")?.status, "warning");
});

test("rejects duplicate target serials", () => {
  assert.throws(
    () => validateDevicePool({ platform: "android", deviceSerials: ["one", "one"] }),
    /must be unique/,
  );
});

const android = {
  id: "a",
  serial: "android-1",
  name: "Pixel",
  platform: "android" as const,
  kind: null,
  booted: true,
};
const ios = {
  id: "i",
  serial: "ios-1",
  name: "iPhone",
  platform: "ios" as const,
  kind: null,
  booted: true,
};
const lease = {
  id: "lease",
  projectId: pool.projectId,
  poolId: "local",
  deviceSerial: android.serial,
  ownerId: "worker",
  status: "leased" as const,
  leasedAt: 1,
  expiresAt: 200,
};

test("a live lease follows the physical phone across pools until its exact expiry", () => {
  const input = {
    pool: { ...pool, deviceSerials: [" android-1 "] },
    devices: [android],
    leases: [lease],
  };
  const active = preflightDevicePool({ ...input, at: 199 });
  assert.equal(active.ok, false);
  assert.deepEqual(active.capacity, { configured: 1, connected: 1, available: 0, leased: 1 });
  assert.equal(active.targets[0]?.leaseOwnerId, "worker");
  assert.equal(active.checks.find((c) => c.id === "available-targets")?.status, "fail");
  assert.equal(preflightDevicePool({ ...input, at: 200 }).capacity.available, 1);
  assert.equal(
    preflightDevicePool({ ...input, at: 199, leases: [{ ...lease, status: "released" }] }).capacity
      .available,
    1,
  );
});

test("a mixed pool allocates only ready, unoccupied phones", () => {
  const input = {
    ...pool,
    deviceSerials: [android.serial, ios.serial, "offline", "cold", "unauthorized", "no-services"],
  };
  const result = preflightDevicePool({
    pool: input,
    devices: [
      android,
      { ...ios, developerMode: "disabled" },
      { ...android, serial: "offline", connectionState: "offline" },
      { ...ios, serial: "cold", booted: false },
      { ...android, serial: "unauthorized", connectionState: "unauthorized" },
      { ...ios, serial: "no-services", developerServicesAvailable: false },
    ],
    leases: [],
  });
  assert.equal(result.ok, true);
  assert.deepEqual(result.capacity, { configured: 6, connected: 4, available: 1, leased: 0 });
  assert.equal(result.checks.find((c) => c.id === "available-targets")?.status, "warning");
  const message = result.checks.find((c) => c.id === "available-targets")?.message;
  assert.match(message ?? "", /approve USB debugging/);
  assert.match(message ?? "", /enable Developer Mode/);
  const wrong = preflightDevicePool({
    pool: { ...pool, platform: "android", deviceSerials: [ios.serial] },
    devices: [ios],
    leases: [],
  });
  assert.equal(wrong.ok, false);
  assert.equal(wrong.capacity.available, 0);
  assert.equal(wrong.checks.find((c) => c.id === "platform")?.status, "fail");
});
