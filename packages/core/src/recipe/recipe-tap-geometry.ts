import { now } from "../collaboration/events.js";
import { resolveStepPoint, type StepPoint } from "@relay/protocol";
import { browserSessionForDevice } from "../browser/browser-live-handles.js";
import { InputNotDispatchedError } from "../device/input-not-dispatched.js";
import {
  rememberedTargetApplication,
  snapshot,
  type Device,
  type SnapshotNode,
} from "../device/device.js";
import { iosSnapshotInputEpoch } from "../ios/ios-snapshot-flight.js";
import { observeIosNativeViewport } from "../ios/ios-native-viewport.js";
import { resolveIosLaunchBundleId } from "../ios/ios-app-launch.js";
import { nativeViewportForTarget } from "../native/native-target-profile.js";
import { currentTargetContext } from "../target/target-context.js";
import { resolveElementRelativePoint } from "./recipe-target-match.js";

/** Keep the logical input space with a tap, without requesting another device observation. */
export function tapCaptureContext(device: Device) {
  const context = currentTargetContext();
  const viewport =
    context.kind === "device"
      ? nativeViewportForTarget({ targetId: context.serial, platform: context.platform })
      : browserSessionForDevice(device)?.page.viewportSize();
  return { tapAt: now(), ...(viewport ? { viewport } : {}) };
}

function snapshotBounds(nodes: SnapshotNode[]): { width: number; height: number } | undefined {
  let width = 0;
  let height = 0;
  for (const node of nodes) {
    if (!node.rect) continue;
    width = Math.max(width, node.rect.x + node.rect.width);
    height = Math.max(height, node.rect.y + node.rect.height);
  }
  return width > 0 && height > 0
    ? { width: Math.round(width), height: Math.round(height) }
    : undefined;
}

type RuntimeBoundsCacheEntry = {
  inputEpoch: number;
  pending: Promise<{ width: number; height: number } | undefined>;
};

/**
 * Legacy snapshot geometry for Android/browser callers. iOS reads the current
 * window for each distinct point action, including manual changes without a
 * confirmed Relay input. A tap reuses its resolved point within that action.
 */
const runtimeBoundsCache = new WeakMap<Device, RuntimeBoundsCacheEntry>();

async function runtimeBounds(
  device: Device,
  expectedIosAppBundleId?: string,
): Promise<{ width: number; height: number } | undefined> {
  let serial = "";
  let context: ReturnType<typeof currentTargetContext> | undefined;
  try {
    context = currentTargetContext();
    if (context.kind === "device") serial = context.serial;
  } catch {
    serial = "";
  }
  const iosTarget = context?.kind === "device" && context.platform === "ios" ? context : undefined;
  if (iosTarget) {
    try {
      const origin = await rememberedTargetApplication(iosTarget);
      const appBundleId = resolveIosLaunchBundleId(origin ?? "");
      if (
        expectedIosAppBundleId &&
        appBundleId !== resolveIosLaunchBundleId(expectedIosAppBundleId)
      )
        throw new Error("Relay is not bound to the recorded application");
      const inputEpoch = iosSnapshotInputEpoch(serial);
      const bounds = await observeIosNativeViewport(serial, appBundleId);
      const currentApplication = await rememberedTargetApplication(iosTarget);
      if (iosSnapshotInputEpoch(serial) !== inputEpoch || currentApplication !== origin)
        throw new Error("The application or confirmed input changed during the bounds read");
      return bounds;
    } catch (error) {
      throw new InputNotDispatchedError(
        "Relay could not verify the current application bounds before using this point. Check the device before trying again.",
        { cause: error },
      );
    }
  }
  const inputEpoch = iosSnapshotInputEpoch(serial);
  const cached = runtimeBoundsCache.get(device);
  if (cached && cached.inputEpoch === inputEpoch) return cached.pending;
  const pending = snapshot(device)
    .then(snapshotBounds)
    .catch(() => undefined);
  runtimeBoundsCache.set(device, { inputEpoch, pending });
  return pending;
}

export async function resolvePointForDevice(
  device: Device,
  point: StepPoint,
  mirrorX = false,
  expectedIosAppBundleId?: string,
): Promise<{ x: number; y: number }> {
  if (point.relativeTo) {
    const resolved = resolveElementRelativePoint(await snapshot(device), point.relativeTo);
    return { x: resolved.x, y: resolved.y };
  }
  const bounds = await runtimeBounds(device, expectedIosAppBundleId);
  const logicalPoint =
    point.anchor && point.referenceBounds
      ? resolveStepPoint(point, bounds ?? point.referenceBounds)
      : { x: point.x, y: point.y };
  // agent-device's XCTest runner accepts logical application coordinates even
  // when raw snapshot children arrive in a portrait-native buffer.
  return mirrorX && bounds
    ? { x: Math.max(0, bounds.width - logicalPoint.x), y: logicalPoint.y }
    : logicalPoint;
}
