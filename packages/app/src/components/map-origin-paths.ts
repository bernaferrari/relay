import { useQueries } from "@tanstack/react-query";
import { useMemo } from "react";
import type { ProductMapScreen } from "@relay/product/map-exploration";
import type { PresentedMapPath } from "./map-presentation";
import type { ImageDimensions } from "./map-canvas-geometry";
import { accessibilityControls } from "./map-accessibility-overlay";

/** Project accessible source controls into map path anchors for the overlay. */
export function useMapOriginPaths(
  visibleScreens: readonly ProductMapScreen[],
  visiblePaths: readonly PresentedMapPath[],
  imageDimensions: ReadonlyMap<string, ImageDimensions>,
  showControlOrigins: boolean,
  loadAccessibilityTree?: (uri: string) => Promise<unknown>,
): PresentedMapPath[] {
  const uris = useMemo(
    () =>
      showControlOrigins && loadAccessibilityTree
        ? [
            ...new Set(
              visibleScreens.flatMap((screen) =>
                screen.accessibilityTreeUri ? [screen.accessibilityTreeUri] : [],
              ),
            ),
          ]
        : [],
    [visibleScreens, showControlOrigins, loadAccessibilityTree],
  );
  const treeValues = useQueries({
    queries: uris.map((uri) => ({
      queryKey: ["map-accessibility", uri],
      queryFn: () => loadAccessibilityTree!(uri),
      staleTime: Infinity,
      retry: false,
    })),
    combine: (results) => results.map((result) => result.data),
  });
  const controlsByScreen = useMemo(() => {
    const trees = new Map(uris.map((uri, index) => [uri, treeValues[index]]));
    return new Map(
      visibleScreens.map((screen) => {
        const dimensions = imageDimensions.get(screen.id);
        const tree = screen.accessibilityTreeUri && trees.get(screen.accessibilityTreeUri);
        return [
          screen.id,
          dimensions && tree ? accessibilityControls(tree, dimensions) : [],
        ] as const;
      }),
    );
  }, [visibleScreens, uris, treeValues, imageDimensions]);
  const originPaths = visiblePaths.map((path) => {
    if (!showControlOrigins || path.sourceAnchor || !path.sourceTarget) return path;
    const target = path.sourceTarget;
    const controls = controlsByScreen.get(path.fromScreenId) ?? [];
    const matches = controls.filter((control) =>
      target.identifier
        ? control.identifier === target.identifier
        : control.label === (target.label ?? target.text),
    );
    const unique = [
      ...new Map(
        matches.map((control) => [
          `${control.x},${control.y},${control.width},${control.height}`,
          control,
        ]),
      ).values(),
    ];
    if (unique.length !== 1) return path;
    const rect = unique[0]!;
    return {
      ...path,
      sourceAnchor: { point: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }, rect },
    };
  });
  return originPaths;
}
