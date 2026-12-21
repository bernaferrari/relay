import { useQuery } from "@tanstack/react-query";
import type { RecordingProductService } from "../data/recording-product-service";
import { recordingQueryKeys } from "../data/recording-queries";
export function useTargetPresentation(
  productService: RecordingProductService,
  selectedTarget?: Parameters<RecordingProductService["presentTargets"]>[0][number],
) {
  const selectedTargetId = selectedTarget?.targetId;
  return useQuery({
    queryKey: recordingQueryKeys.targetPresentation(selectedTargetId ?? "unselected"),
    queryFn: () => productService.presentTargets([selectedTarget!]),
    enabled: Boolean(selectedTarget),
    staleTime: 30_000,
  });
}
