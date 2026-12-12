import type { ProductTestSummary } from "@relay/product/catalog";
import { runStateOf } from "../components/run-status";
import { unrecordedProductName } from "@relay/protocol";

/** Separate explicit unfinished work without treating a previous run as readiness. */
export function isTestDraft(test: ProductTestSummary): boolean {
  return test.stepCount === 0 || unrecordedProductName(test.name);
}

export function testLibraryName(test: ProductTestSummary): string {
  return isTestDraft(test)
    ? test.name.replace(/^(?:UNRECORDED|DRAFT)\b\s*[—–:-]?\s*/u, "") || test.name
    : test.name;
}

export function runTime(run: ProductTestSummary["recentRun"]): number {
  return run ? (run.finishedAt ?? run.startedAt ?? run.queuedAt) : 0;
}

export { relativeTime } from "#lib/relative-time";

export type ResultFilter = "all" | "passed" | "failed" | "running" | "never";

export function resultFilter(value: unknown): ResultFilter {
  return value === "passed" || value === "failed" || value === "running" || value === "never"
    ? value
    : "all";
}

export function matchesResult(test: ProductTestSummary, result: ResultFilter): boolean {
  if (result === "all") return true;
  const state = runStateOf(test.recentRun);
  if (result === "never") return !test.recentRun;
  if (result === "running") return state === "running" || state === "paused";
  return state === result;
}
