import type { DevicePlatform, SnapshotNode } from "../device/device.js";

export function inferSnapshotBounds(
  nodes: SnapshotNode[],
  platform?: DevicePlatform,
): { width: number; height: number } | undefined {
  if (platform === "ios") {
    // XCTest can expose portrait-oriented Window children while its root
    // Application already describes the logical landscape viewport. Taking
    // max child extents turns a 1112×834 iPad into a fictitious 1112×1112
    // square and shifts every normalized point interaction. The application
    // root is the authoritative coordinate space used by XCTest actions.
    const application = nodes.find(
      (node) =>
        node.depth === 0 &&
        node.type === "Application" &&
        node.rect &&
        node.rect.width >= 100 &&
        node.rect.height >= 100,
    );
    if (application?.rect) {
      return {
        width: Math.round(application.rect.width),
        height: Math.round(application.rect.height),
      };
    }
  }
  let maxX = 0;
  let maxY = 0;
  for (const n of nodes) {
    if (!n.rect) continue;
    maxX = Math.max(maxX, n.rect.x + n.rect.width);
    maxY = Math.max(maxY, n.rect.y + n.rect.height);
  }
  if (maxX < 100 || maxY < 100) return undefined;
  return { width: Math.round(maxX), height: Math.round(maxY) };
}
