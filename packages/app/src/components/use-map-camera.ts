import {
  INITIAL_TRANSFORM,
  fitMapToBounds,
  zoomMapAtPoint,
  type MapTransform,
} from "./map-canvas-geometry";
import { useEffect, useRef, useState } from "react";
import type { useMapLayout } from "./use-map-layout";

/** Screens open no smaller than this; Fit still shows the whole map. */
const MAP_OPEN_SCALE = 0.4;

export function useMapCamera({
  appId,
  layout,
  selectedScreenId,
  initialFocus,
  setSelectedScreenId,
  showScreens,
}: {
  appId: string;
  layout: ReturnType<typeof useMapLayout>;
  selectedScreenId?: string;
  initialFocus?: string;
  setSelectedScreenId(id: string): void;
  showScreens: boolean;
}) {
  const { visibleScreens, positions, node, bounds } = layout;
  const [focusScreenId, setFocusScreenId] = useState<string | undefined>(initialFocus);
  const viewportRef = useRef<HTMLElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const zoomLabelRef = useRef<HTMLSpanElement>(null);
  const transformRef = useRef<MapTransform>(INITIAL_TRANSFORM);
  const navigationFrame = useRef(0);
  useEffect(() => () => cancelAnimationFrame(navigationFrame.current), []);

  function applyTransform(next: MapTransform, navigating = false) {
    if (!navigating) cancelAnimationFrame(navigationFrame.current);
    transformRef.current = next;
    if (worldRef.current) {
      worldRef.current.style.transform = `translate3d(${next.x}px, ${next.y}px, 0) scale(${next.scale})`;
      // Screen titles counter-scale so they stay readable when zoomed out.
      worldRef.current.style.setProperty("--map-zoom", String(next.scale));
    }
    if (zoomLabelRef.current) zoomLabelRef.current.textContent = `${Math.round(next.scale * 100)}%`;
  }

  function animateTransform(next: MapTransform) {
    cancelAnimationFrame(navigationFrame.current);
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      applyTransform(next);
      return;
    }
    const start = transformRef.current;
    const startedAt = performance.now();
    const tick = (now: number) => {
      const progress = Math.min(1, (now - startedAt) / 220);
      const eased = 1 - Math.pow(1 - progress, 3);
      applyTransform(
        {
          x: start.x + (next.x - start.x) * eased,
          y: start.y + (next.y - start.y) * eased,
          scale: start.scale + (next.scale - start.scale) * eased,
        },
        true,
      );
      if (progress < 1) navigationFrame.current = requestAnimationFrame(tick);
    };
    navigationFrame.current = requestAnimationFrame(tick);
  }

  function navigationViewportSize() {
    const size = fullViewportSize();
    return { ...size, width: Math.max(240, size.width - 288) };
  }

  function fullViewportSize() {
    const viewport = viewportRef.current;
    return {
      width: viewport?.clientWidth || 900,
      height: viewport?.clientHeight || 560,
    };
  }

  function viewportSize() {
    return selectedScreenId ? navigationViewportSize() : fullViewportSize();
  }
  function fitContent() {
    applyTransform(fitMapToBounds(bounds, viewportSize()));
    viewportRef.current?.focus({ preventScroll: true });
  }
  function zoomBy(multiplier: number) {
    const viewport = fullViewportSize();
    applyTransform(
      zoomMapAtPoint(transformRef.current, transformRef.current.scale * multiplier, {
        x: viewport.width / 2,
        y: viewport.height / 2,
      }),
    );
    viewportRef.current?.focus({ preventScroll: true });
  }

  function focusScreen(screenId: string) {
    setSelectedScreenId(screenId);
    setFocusScreenId(screenId);
  }

  useEffect(() => {
    if (!focusScreenId) return;
    let focusFrame = 0;
    // Wait for the selected screen to render before animating into view.
    const frame = requestAnimationFrame(() => {
      focusFrame = requestAnimationFrame(() => {
        const position = positions.get(focusScreenId);
        if (position)
          animateTransform(
            fitMapToBounds(
              {
                minX: position.x,
                minY: position.y,
                maxX: position.x + node.width,
                maxY: position.y + node.height,
              },
              navigationViewportSize(),
            ),
          );
        setFocusScreenId(undefined);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(focusFrame);
    };
  }, [focusScreenId]);

  function revealScreen(screenId: string) {
    const position = positions.get(screenId);
    if (!position) return;
    const viewport = navigationViewportSize();
    const current = transformRef.current;
    const screen = {
      left: current.x + position.x * current.scale,
      top: current.y + position.y * current.scale,
      right: current.x + (position.x + node.width) * current.scale,
      bottom: current.y + (position.y + node.height) * current.scale,
    };
    const horizontalInset = 28;
    const topInset = 76;
    const bottomInset = 42;
    let x = current.x;
    let y = current.y;
    if (screen.left < horizontalInset) x += horizontalInset - screen.left;
    else if (screen.right > viewport.width - horizontalInset) {
      x -= screen.right - (viewport.width - horizontalInset);
    }
    if (screen.top < topInset) y += topInset - screen.top;
    else if (screen.bottom > viewport.height - bottomInset) {
      y -= screen.bottom - (viewport.height - bottomInset);
    }
    if (x !== current.x || y !== current.y) animateTransform({ ...current, x, y });
  }

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const viewport = viewportRef.current;
      const next = fitMapToBounds(
        bounds,
        {
          width: Math.max(240, (viewport?.clientWidth || 900) - (selectedScreenId ? 288 : 0)),
          height: viewport?.clientHeight || 560,
        },
        MAP_OPEN_SCALE,
      );
      applyTransform(next, true);
    });
    return () => cancelAnimationFrame(frame);
  }, [appId, visibleScreens.length, node]);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (selectedScreenId) revealScreen(selectedScreenId);
    });
    return () => cancelAnimationFrame(frame);
  }, [selectedScreenId, showScreens]);

  // Inspector/sidebar changes resize the viewport, not the world. Keep the
  // existing transform until the user explicitly pans, zooms, or focuses.
  return {
    viewportRef,
    worldRef,
    zoomLabelRef,
    transformRef,
    navigationFrame,
    applyTransform,
    animateTransform,
    viewportSize,
    fitContent,
    zoomBy,
    focusScreen,
    revealScreen,
  };
}
