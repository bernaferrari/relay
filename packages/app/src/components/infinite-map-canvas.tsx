import { useMapLayout } from "./use-map-layout";
import { useMapCamera } from "./use-map-camera";
import type { MapRunOverlay } from "./map-status";
import { useIsMobile } from "@relay/ui-react/hooks/use-mobile";
import { useMapSelection } from "../hooks/use-map-selection";
import { snapMapPreview } from "./map-alignment";
import {
  containedImageRect,
  fitMapToBounds,
  zoomMapAtPoint,
  layoutMapScreens,
  mapContentBounds,
  type MapPoint,
  type MapTransform,
} from "./map-canvas-geometry";
export * from "./map-canvas-geometry";
import { ScreenInspector } from "./map-screen-inspector";
import { useMapOriginPaths } from "./map-origin-paths";
/** @jsxImportSource react */
import type { ProductMapPath, ProductMapScreen } from "@relay/product/map-exploration";
import { MapCanvasPanels } from "./infinite-map-canvas-panels";
import { MapCanvasViewport } from "./infinite-map-canvas-viewport";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent,
} from "react";

export function InfiniteMapCanvas({
  appId,
  screens,
  paths,
  loadScreenshot,
  loadAccessibilityTree,
  onUpdateScreen,
  onRefreshScreen,
  onMergeScreen,
  saving = false,
  initialPathId,
  initialScreenId,
  onScreenChange,
  onPathChange,
  runs,
}: {
  runs?: MapRunOverlay;
  initialPathId?: string;
  initialScreenId?: string;
  onScreenChange?(id: string | undefined): void;
  onPathChange?(id: string | undefined): void;
  saving?: boolean;
  onRefreshScreen?: (screen: ProductMapScreen) => void;
  onMergeScreen?: (screen: ProductMapScreen) => void;
  onUpdateScreen?: (
    screenId: string,
    patch: { title?: string; position?: MapPoint },
  ) => Promise<void>;
  loadScreenshot?: (uri: string) => Promise<Blob>;
  loadAccessibilityTree?: (uri: string) => Promise<unknown>;
  appId: string;
  screens: readonly ProductMapScreen[];
  paths: readonly ProductMapPath[];
}) {
  const layout = useMapLayout({ appId, screens, paths, initialPathId, initialScreenId });
  const {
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
  } = layout;
  const [screenSearch, setScreenSearch] = useState("");
  const isMobile = useIsMobile();
  const [screensPreference, setShowScreens] = useState<boolean | null>(null);
  const showScreens = screensPreference ?? !isMobile;
  const [handTool, setHandTool] = useState(false);
  const [showInteractionTargets, setShowInteractionTargets] = useState(false);
  // Arrows leave from the control that caused them, like a prototype hotspot.
  const [showControlOrigins, setShowControlOrigins] = useState(true);
  const [spacePan, setSpacePan] = useState(false);
  const panningTool = handTool || spacePan;
  const [selectedPathId, setSelectedPathId] = useMapSelection(initialPathId, onPathChange);
  const selectedPath = visiblePaths.find((path) => path.id === selectedPathId);
  const [selectedScreenId, setSingleScreenId] = useMapSelection(initialScreenId, onScreenChange);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [marquee, setMarquee] = useState<{ x: number; y: number; width: number; height: number }>();
  function setSelectedScreenId(id: string | undefined) {
    setSingleScreenId(id);
    setSelectedIds(new Set(id ? [id] : []));
  }
  const selected = visibleScreens.find((screen) => screen.id === selectedScreenId);
  const originPaths = useMapOriginPaths(
    visibleScreens,
    visiblePaths,
    imageDimensions,
    showControlOrigins,
    loadAccessibilityTree,
  );
  // Resolve ordering as paired trees arrive, not only after a manual reset.
  // Retain the ordering when the overlay is hidden; toggling it off must not
  // move the map back to creation order. Manual positions still override it.
  useEffect(() => {
    if (!showControlOrigins || !autoArrange) return;
    setLayoutAnchors((current) => {
      const next = new Map(current);
      let changed = false;
      for (const path of originPaths) {
        if (!path.sourceAnchor) continue;
        if (JSON.stringify(current.get(path.id)) === JSON.stringify(path.sourceAnchor)) continue;
        next.set(path.id, path.sourceAnchor);
        changed = true;
      }
      return changed ? next : current;
    });
  }, [originPaths, showControlOrigins, autoArrange]);
  const camera = useMapCamera({
    appId,
    layout,
    selectedScreenId,
    initialFocus: initialScreenId ?? selectedPath?.fromScreenId,
    setSelectedScreenId,
    showScreens,
  });
  const dragRef = useRef<
    | {
        pointerId: number;
        mode: "pan" | "select";
        base: Set<string>;
        origin: MapPoint;
        transform: MapTransform;
      }
    | undefined
  >(undefined);
  const markerId = `${useId().replaceAll(":", "")}`;

  function resetView() {
    setLayoutAnchors(new Map(originPaths.map((path) => [path.id, path.sourceAnchor])));
    setArrangedEdits(new Map());
    const resetPositions = layoutMapScreens(
      autoArrange
        ? visibleScreens.map((screen) => ({ ...screen, position: undefined }))
        : visibleScreens,
      originPaths,
      node,
    );
    camera.animateTransform(
      fitMapToBounds(mapContentBounds(visibleScreens, resetPositions), camera.viewportSize()),
    );
    camera.viewportRef.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    const release = () => setSpacePan(false);
    const keyup = (event: globalThis.KeyboardEvent) => {
      if (event.code === "Space") release();
    };
    window.addEventListener("keyup", keyup);
    window.addEventListener("blur", release);
    return () => {
      window.removeEventListener("keyup", keyup);
      window.removeEventListener("blur", release);
    };
  }, []);

  function alignedDragPosition(
    drag: NonNullable<typeof nodeDrag.current>,
    event: PointerEvent<HTMLElement>,
  ) {
    const scale = camera.transformRef.current.scale;
    const raw = {
      x: drag.position.x + (event.clientX - drag.start.x) / scale,
      y: drag.position.y + (event.clientY - drag.start.y) / scale,
    };
    if (event.altKey) return { position: raw, guides: [] };
    const boxFor = (id: string, point: MapPoint) =>
      containedImageRect(
        {
          x: point.x,
          y: point.y + node.titleHeight + node.gap,
          width: node.width,
          height: node.imageHeight,
        },
        imageDimensions.get(id) ?? { width: node.width, height: node.imageHeight },
        "top",
      )!;
    const neighbors = [...positions]
      .filter(([id]) => !drag.members.has(id))
      .map(([id, point]) => boxFor(id, point));
    const snap = snapMapPreview(boxFor(drag.id, raw), neighbors, scale);
    return { position: { x: raw.x + snap.dx, y: raw.y + snap.dy }, guides: snap.guides };
  }

  function handlePointerDown(event: PointerEvent<HTMLElement>) {
    cancelAnimationFrame(camera.navigationFrame.current);
    if (
      (event.button !== 0 && event.button !== 1) ||
      (!panningTool && (event.target as HTMLElement).closest("button, a, input"))
    )
      return;
    dragRef.current = {
      pointerId: event.pointerId,
      mode: panningTool || event.button === 1 ? "pan" : "select",
      base: event.shiftKey ? new Set(selectedIds) : new Set(),
      origin: { x: event.clientX, y: event.clientY },
      transform: camera.transformRef.current,
    };
    if (dragRef.current.mode === "pan") event.currentTarget.dataset.panning = "true";
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  function handlePointerMove(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.mode === "select") {
      const viewport = event.currentTarget.getBoundingClientRect();
      const box = {
        x: Math.min(drag.origin.x, event.clientX) - viewport.left,
        y: Math.min(drag.origin.y, event.clientY) - viewport.top,
        width: Math.abs(event.clientX - drag.origin.x),
        height: Math.abs(event.clientY - drag.origin.y),
      };
      setMarquee(box);
      const ids = new Set(drag.base);
      for (const [id, point] of positions) {
        const left = point.x * drag.transform.scale + drag.transform.x;
        const top = point.y * drag.transform.scale + drag.transform.y;
        if (
          left < box.x + box.width &&
          left + node.width * drag.transform.scale > box.x &&
          top < box.y + box.height &&
          top + node.height * drag.transform.scale > box.y
        )
          ids.add(id);
      }
      setSelectedIds(ids);
      return;
    }
    camera.applyTransform({
      x: drag.transform.x + event.clientX - drag.origin.x,
      y: drag.transform.y + event.clientY - drag.origin.y,
      scale: drag.transform.scale,
    });
  }

  function endPointerDrag(event: PointerEvent<HTMLElement>) {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    const origin = dragRef.current.origin;
    if (dragRef.current.mode === "select") {
      setSingleScreenId(undefined);
      setSelectedPathId(undefined);
    }
    setMarquee(undefined);
    if (
      Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 3 &&
      !(event.target as HTMLElement).closest("button")
    )
      setSelectedScreenId(undefined);
    dragRef.current = undefined;
    delete event.currentTarget.dataset.panning;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }

  function handleWheel(event: WheelEvent<HTMLElement>) {
    event.preventDefault();
    if (!event.ctrlKey && !event.metaKey) {
      const current = camera.transformRef.current;
      camera.applyTransform({
        ...current,
        x: current.x - event.deltaX,
        y: current.y - event.deltaY,
      });
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const point = { x: event.clientX - rect.left, y: event.clientY - rect.top };
    const intensity = event.deltaMode === 1 ? 0.025 : event.deltaMode === 2 ? 0.18 : 0.0015;
    const nextScale = camera.transformRef.current.scale * Math.exp(-event.deltaY * intensity);
    camera.applyTransform(zoomMapAtPoint(camera.transformRef.current, nextScale, point));
  }

  function handleKeyDown(event: KeyboardEvent<HTMLElement>) {
    if ((event.target as HTMLElement).closest("input, textarea, select")) return;
    event.stopPropagation();
    if (
      event.code === "Space" &&
      (event.target === camera.viewportRef.current ||
        (event.target as HTMLElement).closest('[data-slot="map-screen"]'))
    ) {
      event.preventDefault();
      setSpacePan(true);
      return;
    }
    if (event.key === "Escape") {
      setSelectedScreenId(undefined);
      setMarquee(undefined);
      dragRef.current = undefined;
      return;
    }
    if (event.key.toLowerCase() === "h") {
      setHandTool(true);
      return;
    }
    if (event.key.toLowerCase() === "v") {
      setHandTool(false);
      return;
    }
    const distance = event.shiftKey ? 160 : 72;
    const current = camera.transformRef.current;
    const moves: Partial<Record<string, MapTransform>> = {
      ArrowLeft: { ...current, x: current.x + distance },
      ArrowRight: { ...current, x: current.x - distance },
      ArrowUp: { ...current, y: current.y + distance },
      ArrowDown: { ...current, y: current.y - distance },
    };
    const move = moves[event.key];
    if (move) {
      event.preventDefault();
      camera.applyTransform(move);
      return;
    }
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      camera.zoomBy(1.18);
    } else if (event.key === "-") {
      event.preventDefault();
      camera.zoomBy(1 / 1.18);
    } else if (event.key === "0") {
      event.preventDefault();
      resetView();
    } else if (event.key.toLowerCase() === "f") {
      event.preventDefault();
      if (event.shiftKey && selectedScreenId) camera.focusScreen(selectedScreenId);
      else camera.fitContent();
    }
  }

  return (
    <section
      className="relative flex min-h-0 flex-1 overflow-hidden bg-muted/40"
      aria-label="App Map explorer"
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      <MapCanvasPanels
        appId={appId}
        screens={screens}
        paths={paths}
        visibleScreens={visibleScreens}
        showIntermediateScreens={showIntermediateScreens}
        setShowIntermediateScreens={(value) => {
          setSelectedPathId(undefined);
          setSelectedScreenId(undefined);
          setShowIntermediateScreens(value);
          setArrangedEdits(new Map());
        }}
        showScreens={showScreens}
        setShowScreens={setShowScreens}
        screenSearch={screenSearch}
        setScreenSearch={setScreenSearch}
        selectedScreenId={selectedScreenId}
        selectScreen={setSelectedScreenId}
        focusScreen={camera.focusScreen}
        revealScreen={camera.revealScreen}
        loadScreenshot={loadScreenshot}
        handTool={handTool}
        setHandTool={setHandTool}
        zoomLabelRef={camera.zoomLabelRef}
        zoomBy={camera.zoomBy}
        fitContent={camera.fitContent}
        showInteractionTargets={showInteractionTargets}
        setShowInteractionTargets={setShowInteractionTargets}
        showControlOrigins={showControlOrigins}
        setShowControlOrigins={setShowControlOrigins}
        layoutMode={layoutMode}
        setLayoutMode={setLayoutMode}
        originPaths={originPaths}
        setLayoutAnchors={setLayoutAnchors}
        setArrangedEdits={setArrangedEdits}
        animateTransform={camera.animateTransform}
        viewportSize={camera.viewportSize}
        resetView={resetView}
        selectedPath={selectedPath}
        setSelectedPathId={setSelectedPathId}
      >
        <MapCanvasViewport
          viewportRef={camera.viewportRef}
          panningTool={panningTool}
          marquee={marquee}
          selectedIds={selectedIds}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={endPointerDrag}
          onPointerCancel={endPointerDrag}
          onWheel={handleWheel}
          onKeyDown={handleKeyDown}
          worldProps={{
            screenStatus: runs?.status,
            worldRef: camera.worldRef,
            transformRef: camera.transformRef,
            navigationFrame: camera.navigationFrame,
            nodeDrag,
            suppressNodeClick,
            alignmentGuides,
            visibleScreens,
            visiblePaths,
            originPaths,
            positions,
            selectedPathId,
            markerId,
            selectedScreenId,
            selectedIds,
            panningTool,
            showControlOrigins,
            showInteractionTargets,
            imageDimensions,
            node,
            layoutMode,
            loadScreenshot,
            loadAccessibilityTree,
            setImageDimensions,
            onSelectScreen: setSelectedScreenId,
            clearSelectedScreen: () => setSingleScreenId(undefined),
            setSelectedIds,
            onFocusScreen: camera.focusScreen,
            onRevealScreen: camera.revealScreen,
            onSelectPath: (pathId) => setSelectedPathId(pathId),
            alignedDragPosition,
            setAlignmentGuides,
            setDragged,
            setArrangedEdits,
            onUpdateScreen,
            saving,
          }}
        />
      </MapCanvasPanels>
      <ScreenInspector
        onFocusScreen={() => selectedScreenId && camera.focusScreen(selectedScreenId)}
        loadScreenshot={loadScreenshot}
        screen={selected}
        paths={visiblePaths}
        onSelectScreen={camera.focusScreen}
        onSelectPath={setSelectedPathId}
        onRefresh={onRefreshScreen && selected ? () => onRefreshScreen(selected) : undefined}
        onMerge={onMergeScreen && selected ? () => onMergeScreen(selected) : undefined}
        onRename={onUpdateScreen ? (title) => onUpdateScreen(selected!.id, { title }) : undefined}
        saving={saving}
        onClose={() => {
          setSelectedScreenId(undefined);
          camera.viewportRef.current?.focus({ preventScroll: true });
        }}
      />
    </section>
  );
}
