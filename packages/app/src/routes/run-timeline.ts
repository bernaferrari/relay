import type { ProductRunReportOverview } from "../data/run-product-service";
type Timeline = ProductRunReportOverview["timeline"];

/** Navigation uses original report indexes, even when setup is collapsed.
 * Test numbering excludes setup, while failure navigation covers every step. */
export function runTimeline(timeline: Timeline, selected: number, showSetup: boolean) {
  const setupCount = timeline.filter((item) => item.phase === "setup").length;
  const setupVisible =
    showSetup || setupCount === timeline.length || timeline[selected]?.phase === "setup";
  const rows = [];
  let failureCount = 0;
  let previousFailure: number | undefined;
  let nextFailure: number | undefined;
  let lastFailure: number | undefined;
  let testNumber = 0;
  let selectedTestNumber = 0;
  for (const [index, item] of timeline.entries()) {
    if (item.state === "failed") {
      failureCount++;
      lastFailure = index;
      if (index < selected) previousFailure = index;
      if (index > selected && nextFailure === undefined) nextFailure = index;
    }
    if (item.phase === "setup" && !setupVisible) continue;
    if (item.phase === "test") testNumber++;
    if (index === selected) selectedTestNumber = testNumber;
    rows.push({ item, index, number: item.phase === "test" ? testNumber : index + 1 });
  }
  return {
    setupCount,
    setupVisible,
    rows,
    canToggleSetup: setupCount > 0 && setupCount < timeline.length,
    firstNonSetup: timeline.findIndex((item) => item.phase !== "setup"),
    selectedIsSetup: timeline[selected]?.phase === "setup",
    label:
      timeline[selected]?.phase === "test"
        ? `Test step ${selectedTestNumber} of ${testNumber}`
        : `Step ${selected + 1} of ${timeline.length}`,
    failureCount,
    previousFailure,
    nextFailure,
    lastFailure,
  };
}
export type RunTimeline = ReturnType<typeof runTimeline>;

export function navigateTimeline(rows: RunTimeline["rows"], position: number, key: string) {
  switch (key) {
    case "ArrowDown":
      return rows[Math.min(rows.length - 1, position + 1)]?.index;
    case "ArrowUp":
      return rows[Math.max(0, position - 1)]?.index;
    case "Home":
      return rows[0]?.index;
    case "End":
      return rows.at(-1)?.index;
  }
}
