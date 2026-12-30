import { compactMap, type PresentedMapPath } from "./map-presentation";
import { separateMapScreens } from "./map-layout";
import { type AlignmentGuide } from "./map-alignment";
import {
  layoutMapScreens,
  mapContentBounds,
  type MapPoint,
  type ImageDimensions,
} from "./map-canvas-geometry";
import { useMapNodeSize } from "./use-map-node-size";
import type { ProductMapPath, ProductMapScreen } from "@relay/product/map-exploration";
import { useMemo, useRef, useState } from "react";

export function useMapLayout({
  appId,
  screens,
  paths,
  initialPathId,
  initialScreenId,
}: {
  appId: string;
  screens: readonly ProductMapScreen[];
  paths: readonly ProductMapPath[];
  initialPathId?: string;
  initialScreenId?: string;
}) {
  const [showIntermediateScreens, setShowIntermediateScreens] = useState(false);
  const presentation = useMemo(() => {
    const boundedScreens = screens.slice(0, 500);
    const boundedPaths: PresentedMapPath[] = paths.slice(0, 500);
    return showIntermediateScreens
      ? { screens: boundedScreens, paths: boundedPaths }
      : compactMap(boundedScreens, boundedPaths, initialScreenId, initialPathId);
  }, [screens, paths, showIntermediateScreens, initialScreenId, initialPathId]);
  const visibleScreens = useMemo(() => {
    const arranged = layoutMapScreens(presentation.screens, presentation.paths);
    return [...presentation.screens].sort((a, b) => {
      const left = arranged.get(a.id)!;
      const right = arranged.get(b.id)!;
      return left.x - right.x || left.y - right.y || a.id.localeCompare(b.id);
    });
  }, [presentation]);
  const visiblePaths = presentation.paths;
  const [alignmentGuides, setAlignmentGuides] = useState<AlignmentGuide[]>([]);
  const [dragged, setDragged] = useState<{ id: string; position: MapPoint }>();
  const suppressNodeClick = useRef(false);
  const nodeDrag = useRef<
    | {
        id: string;
        start: MapPoint;
        position: MapPoint;
        moved: boolean;
        members: Map<string, MapPoint>;
      }
    | undefined
  >(undefined);
  const [layoutMode, setLayoutMode] = useState<"saved" | "aligned">("aligned");
  const autoArrange = layoutMode !== "saved";
  const [arrangedEdits, setArrangedEdits] = useState<Map<string, MapPoint>>(() => new Map());
  const [layoutAnchors, setLayoutAnchors] = useState<Map<string, ProductMapPath["sourceAnchor"]>>(
    () => new Map(),
  );
  const arrangementPaths = useMemo(
    () =>
      visiblePaths.map((path) => ({
        ...path,
        sourceAnchor: layoutAnchors.get(path.id) ?? path.sourceAnchor,
      })),
    [visiblePaths, layoutAnchors],
  );
  const [imageDimensions, setImageDimensions] = useState<Map<string, ImageDimensions>>(
    () => new Map(),
  );
  const node = useMapNodeSize(appId, imageDimensions);
  const positions = useMemo(() => {
    let result = new Map(
      layoutMapScreens(
        autoArrange
          ? visibleScreens.map((screen) => ({ ...screen, position: undefined }))
          : visibleScreens,
        arrangementPaths,
        node,
      ),
    );
    for (const [id, point] of arrangedEdits) result.set(id, point);
    if (arrangedEdits.size)
      result = separateMapScreens(result, new Set(arrangedEdits.keys()), node.width, node.height);
    if (dragged) {
      const drag = nodeDrag.current;
      if (drag)
        for (const [id, origin] of drag.members)
          result.set(id, {
            x: origin.x + dragged.position.x - drag.position.x,
            y: origin.y + dragged.position.y - drag.position.y,
          });
      else result.set(dragged.id, dragged.position);
    }
    return result;
  }, [visibleScreens, arrangementPaths, dragged, autoArrange, arrangedEdits, layoutMode, node]);
  const bounds = useMemo(
    () => mapContentBounds(visibleScreens, positions, node),
    [positions, visibleScreens, node],
  );
  return {
    showIntermediateScreens,
    setShowIntermediateScreens,
    visibleScreens,
    visiblePaths,
    alignmentGuides,
    setAlignmentGuides,
    setDragged,
    suppressNodeClick,
    nodeDrag,
    layoutMode,
    setLayoutMode,
    autoArrange,
    setArrangedEdits,
    setLayoutAnchors,
    imageDimensions,
    setImageDimensions,
    node,
    positions,
    bounds,
  };
}
