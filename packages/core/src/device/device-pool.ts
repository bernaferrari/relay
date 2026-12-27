import type { DeviceLease, DevicePool, LocalCampaignCapacityTargetFact } from "@relay/protocol";
import { readControlStore, type ControlStore } from "../collaboration/collaboration-store.js";
import { now } from "../time.js";
import type { ListedDevice } from "../workspace/workspace.js";

// A serial is exclusive across pools and projects. Only project members can see
// who holds a lease or its expiry. A foreign claim is an occupancy fact only.
export type CapacityLease = DeviceLease | { deviceSerial: string; occupied: true };

type LeaseScope = { organizationId: string; projectId: string };

function scopedDeviceLease(
  store: ControlStore,
  scope: LeaseScope,
  deviceSerial: string,
  at: number,
): CapacityLease | undefined {
  const lease = store.activeLeaseOnDevice(deviceSerial, at);
  if (!lease) return undefined;
  if (
    lease.projectId !== scope.projectId ||
    (lease.organizationId
      ? lease.organizationId !== scope.organizationId
      : lease.controlScope === "local-project") ||
    !store.exclusiveLease(lease.id, at)
  ) {
    return { deviceSerial, occupied: true };
  }
  return lease;
}

/** Use the serial index for interactive commands, even after a long run history. */
export function readActiveDeviceLease(scope: LeaseScope, deviceSerial: string) {
  return readControlStore((store) => scopedDeviceLease(store, scope, deviceSerial, now()));
}

export async function readCapacityLeases(input: {
  scope: LeaseScope;
  targetIds: readonly string[];
  devices: readonly ListedDevice[];
  at: number;
}): Promise<CapacityLease[]> {
  const attached = new Set(input.devices.map((device) => device.serial));
  const serials = new Set(input.targetIds.map((id) => id.trim()).filter(Boolean));
  return readControlStore((store) => {
    const result: CapacityLease[] = [];
    for (const deviceSerial of serials) {
      const lease = scopedDeviceLease(store, input.scope, deviceSerial, input.at);
      // Never disclose another project's occupancy for arbitrary guessed IDs.
      if (lease && (!("occupied" in lease) || attached.has(deviceSerial))) result.push(lease);
    }
    return result;
  });
}

export function activeCapacityLeases(leases: readonly CapacityLease[], at: number) {
  return new Map(
    leases
      .filter((lease) => "occupied" in lease || (lease.status === "leased" && lease.expiresAt > at))
      .map((lease) => [lease.deviceSerial, lease]),
  );
}

export function mobileTargetAvailability(
  platform: DevicePool["platform"],
  device: ListedDevice | undefined,
): Pick<LocalCampaignCapacityTargetFact, "availability" | "reason"> {
  if (!device) return { availability: "unavailable", reason: "missing" };
  if (platform !== "mixed" && device.platform !== platform) {
    return { availability: "unavailable", reason: "platform-mismatch" };
  }
  if (device.connectionState === "offline" || device.connectionState === "unauthorized") {
    return { availability: "unavailable", reason: "offline" };
  }
  if (device.booted === false) return { availability: "unavailable", reason: "not-booted" };
  if (device.developerMode === "disabled") {
    return { availability: "unavailable", reason: "developer-mode-disabled" };
  }
  if (device.developerServicesAvailable === false) {
    return { availability: "unavailable", reason: "developer-services-unavailable" };
  }
  if (
    device.readiness &&
    [
      device.readiness.previewPixels,
      device.readiness.semanticControl,
      device.readiness.evidenceCapture,
    ].some((capability) => capability.freshness === "stale")
  ) {
    return { availability: "stale", reason: "stale-readiness" };
  }
  return { availability: "available" };
}

const readinessAdvice = {
  offline: "reconnect the device",
  "not-booted": "start the device",
  "developer-mode-disabled": "enable Developer Mode",
  "developer-services-unavailable": "check developer services in Xcode",
  "stale-readiness": "refresh device readiness",
};

export type DevicePoolTargetStatus = {
  serial: string;
  connected: boolean;
  platform?: "android" | "ios";
  name?: string;
  lease: "available" | "leased";
  leaseOwnerId?: string;
  leaseExpiresAt?: number;
};

export type DevicePoolPreflight = {
  poolId: string;
  ok: boolean;
  checkedAt: number;
  capacity: {
    configured: number;
    connected: number;
    available: number;
    leased: number;
  };
  targets: DevicePoolTargetStatus[];
  checks: Array<{
    id: string;
    status: "pass" | "warning" | "fail";
    message: string;
  }>;
};

export function validateDevicePool(input: Pick<DevicePool, "platform" | "deviceSerials">): void {
  const serials = input.deviceSerials.map((serial) => serial.trim());
  if (serials.some((serial) => !serial)) throw new Error("Device pool serials cannot be empty");
  if (new Set(serials).size !== serials.length) {
    throw new Error("Device pool serials must be unique");
  }
}

export function preflightDevicePool(input: {
  pool: DevicePool;
  devices: ListedDevice[];
  leases: readonly CapacityLease[];
  at?: number;
}): DevicePoolPreflight {
  validateDevicePool(input.pool);
  const at = input.at ?? Date.now();
  const devices = new Map(input.devices.map((device) => [device.serial, device]));
  const activeLeases = activeCapacityLeases(input.leases, at);
  const blocked: string[] = [];
  let available = 0;
  const targets = input.pool.deviceSerials.map((raw): DevicePoolTargetStatus => {
    const serial = raw.trim();
    const device = devices.get(serial);
    const lease = activeLeases.get(serial);
    const status = mobileTargetAvailability(input.pool.platform, device);
    if (status.availability === "available" && !lease) available++;
    if (status.reason && status.reason !== "missing" && status.reason !== "platform-mismatch") {
      const advice =
        device?.connectionState === "unauthorized"
          ? "approve USB debugging on the device"
          : readinessAdvice[status.reason];
      blocked.push(serial + " (" + advice + ")");
    }
    return {
      serial,
      connected: Boolean(
        device && (!device.connectionState || device.connectionState === "connected"),
      ),
      ...(device ? { platform: device.platform, name: device.name } : {}),
      lease: lease ? "leased" : "available",
      ...(lease && "projectId" in lease && lease.projectId === input.pool.projectId
        ? { leaseOwnerId: lease.ownerId, leaseExpiresAt: lease.expiresAt }
        : {}),
    };
  });
  const connected = targets.filter((target) => target.connected).length;
  const leased = targets.filter((target) => target.connected && target.lease === "leased").length;
  const platformMismatch = targets.filter(
    (target) =>
      target.platform && input.pool.platform !== "mixed" && target.platform !== input.pool.platform,
  );
  const checks: DevicePoolPreflight["checks"] = [
    {
      id: "configured-targets",
      status: targets.length > 0 ? "pass" : "fail",
      message:
        targets.length > 0 ? `${targets.length} target(s) configured` : "Pool has no targets",
    },
    {
      id: "connected-targets",
      status:
        connected === targets.length && connected > 0 ? "pass" : connected > 0 ? "warning" : "fail",
      message: `${connected} of ${targets.length} target(s) connected`,
    },
    {
      id: "platform",
      status: platformMismatch.length === 0 ? "pass" : "fail",
      message:
        platformMismatch.length === 0
          ? `Connected targets match the ${input.pool.platform} pool`
          : `${platformMismatch.length} listed target(s) do not match the pool platform`,
    },
    {
      id: "available-targets",
      status: available === 0 ? "fail" : blocked.length ? "warning" : "pass",
      message:
        `${available} of ${targets.length} available. ${leased} leased.` +
        (blocked.length ? " Check " + blocked.join(", ") + "." : ""),
    },
  ];
  return {
    poolId: input.pool.id,
    ok: !checks.some((check) => check.status === "fail"),
    checkedAt: at,
    capacity: {
      configured: targets.length,
      connected,
      available,
      leased,
    },
    targets,
    checks,
  };
}
