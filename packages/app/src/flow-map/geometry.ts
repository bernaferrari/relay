import type { Diagram, Vertex } from "./model";

export type Point = { x: number; y: number };
export type Size = { width: number; height: number };
export type Camera = Point & { zoom: number };
export const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));
export function fit(bounds: Size & Pick<Diagram, "entryY">, stage: Size, initial = false): Camera {
  const column = bounds.width < 300;
  const availableHeight = Math.max(1, stage.height - 96);
  const fullHeight = availableHeight / bounds.height;
  const readableScale = column
    ? clamp((stage.width - 32) / bounds.width, 0.2, 1)
    : fullHeight >= 0.6
      ? Math.min(fullHeight, 0.73)
      : 0.78;
  const zoom = clamp(
    Math.min((stage.width - 64) / bounds.width, fullHeight),
    initial ? readableScale : 0.002,
    initial ? 1.14 : 1.4,
  );
  // For a tall path map, show the origin of the branches above the controls.
  // Fit map still uses the entire diagram, and folded paths start at the top.
  const y =
    initial && bounds.entryY !== undefined && bounds.height * zoom > availableHeight
      ? clamp(
          16 + availableHeight / 2 - bounds.entryY * zoom,
          16 + availableHeight - bounds.height * zoom,
          16,
        )
      : Math.max(column ? 60 : 16, (stage.height - bounds.height * zoom) / 2 - 28);
  return {
    zoom,
    x: Math.max(column ? 16 : 32, (stage.width - bounds.width * zoom) / 2),
    y,
  };
}
export function zoomAt(cam: Camera, point: Point, scale: number): Camera {
  const zoom = clamp(scale, 0.002, 2.4);
  const k = zoom / cam.zoom;
  return { zoom, x: point.x - (point.x - cam.x) * k, y: point.y - (point.y - cam.y) * k };
}
export function center(cam: Camera, size: Size, at: Point, zoom = cam.zoom): Camera {
  return { zoom, x: size.width / 2 - at.x * zoom, y: size.height / 2 - at.y * zoom - 10 };
}
export function focus(cam: Camera, size: Size, v: Vertex): Camera {
  const { x, y, width, height } = v;
  const left = x * cam.zoom + cam.x,
    top = y * cam.zoom + cam.y;
  if (
    cam.zoom >= 0.7 &&
    left > 10 &&
    top > 10 &&
    left + width * cam.zoom < size.width - 10 &&
    top + height * cam.zoom < size.height - 56
  )
    return cam;
  return center(cam, size, { x: x + width / 2, y: y + height / 2 }, Math.max(0.88, cam.zoom));
}
export function wire(node: Vertex) {
  const parent = node.parent!;
  if (node.incoming === "top")
    return `M${parent.x + parent.width / 2},${parent.y + parent.height} V${node.y}`;
  const back = node.incoming === "right";
  const x = parent.x + (back ? 0 : parent.width),
    y = parent.y + parent.height / 2;
  const to = node.x + (back ? node.width : 0);
  const end = node.y + node.height / 2;
  const bend = (to - x) * 0.52;
  return `M${x},${y} C${x + bend},${y} ${to - bend},${end} ${to},${end}`;
}
export function miniGeometry(graph: Diagram, camera: Camera, stage: Size) {
  const mini = Math.min(128 / graph.width, 82 / graph.height);
  const x = clamp(-camera.x / camera.zoom, 0, graph.width);
  const y = clamp(-camera.y / camera.zoom, 0, graph.height);
  return {
    mini,
    width: graph.width * mini,
    height: graph.height * mini,
    left: x * mini,
    top: y * mini,
    w: clamp((stage.width - camera.x) / camera.zoom - x, 0, graph.width - x) * mini,
    h: clamp((stage.height - camera.y) / camera.zoom - y, 0, graph.height - y) * mini,
  };
}
