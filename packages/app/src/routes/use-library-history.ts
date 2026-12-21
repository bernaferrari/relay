import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import type { ProductTestSummary } from "@relay/product/catalog";
import { catalogQueryKeys } from "../data/catalog-queries";
import type { CatalogProductService } from "../data/catalog-product-service";
import { runTime } from "./test-library-presentation";

export function useLibraryHistory(
  catalogService: CatalogProductService,
  app: string,
  tests?: readonly ProductTestSummary[],
) {
  const recent = useQuery({
    queryKey: [...catalogQueryKeys.runs, "library", app],
    queryFn: () => catalogService.listRuns({ appMapId: app || undefined }),
    enabled: Boolean(tests?.some((test) => test.recentRun)),
    retry: false,
    staleTime: 10000,
  });
  const all = useMemo(() => {
    const grouped = new Map<string, NonNullable<ProductTestSummary["recentRun"]>[]>();
    for (const run of recent.data ?? []) {
      if (!run.testId || !run.appMapId || run.batchId) continue;
      const key = JSON.stringify([run.appMapId, run.testId]);
      const list = grouped.get(key) ?? [];
      list.push(run);
      grouped.set(key, list);
    }
    return (tests ?? []).map((test) => {
      const list = grouped.get(JSON.stringify([test.appMapId, test.id]));
      if (!list || list.length < 2) return test;
      const results = list.sort((a, b) => runTime(b) - runTime(a)).slice(0, 8);
      return results[0]?.id === test.recentRun?.id
        ? { ...test, recentResults: results.reverse() }
        : test;
    });
  }, [recent.data, tests]);
  // A Test id can exist in two Apps; its App disambiguates links.
  const shared = useMemo(() => {
    const seen = new Set<string>();
    const repeated = new Set<string>();
    for (const test of all) (seen.has(test.id) ? repeated : seen).add(test.id);
    return repeated;
  }, [all]);
  const byKey = useMemo(
    () => new Map(all.map((test) => [`${test.appMapId}:${test.id}`, test])),
    [all],
  );

  return { all, shared, byKey };
}
