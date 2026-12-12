/** @jsxImportSource react */
import { Tooltip, TooltipContent, TooltipTrigger } from "@relay/ui-react/components/tooltip";
import type { RunState } from "./run-status";

const DOT: Record<RunState, { className: string; label: string }> = {
  passed: { className: "bg-success", label: "passed" },
  review: { className: "bg-warning", label: "needs review" },
  failed: { className: "bg-destructive", label: "failed" },
  blocked: { className: "bg-warning-foreground/60", label: "could not run" },
  paused: { className: "bg-warning", label: "paused" },
  running: { className: "bg-info animate-pulse motion-reduce:animate-none", label: "running" },
  cancelled: { className: "bg-muted-foreground/40", label: "cancelled" },
  "not-run": { className: "border border-muted-foreground/50", label: "not run" },
};

/**
 * The last few results of the same Test, oldest to newest, so one row shows
 * whether a failure is new, recurring, or flaky. The newest dot is this run.
 */
export function RunHistoryDots({ states }: { states: readonly RunState[] }) {
  if (states.length < 2) return null;
  const counts = states.reduce<Partial<Record<RunState, number>>>(
    (total, state) => ({ ...total, [state]: (total[state] ?? 0) + 1 }),
    {},
  );
  const summary = Object.entries(counts)
    .map(([state, count]) => `${count} ${DOT[state as RunState].label}`)
    .join(", ");
  return (
    // Hover explains the dots: which runs, in which order, and what they add up to.
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            role="img"
            data-slot="run-history-dots"
            aria-label={`Last ${states.length} runs of this test, oldest to newest: ${summary}`}
            className="flex shrink-0 items-center gap-0.5 py-1"
          />
        }
      >
        {states.map((state, index) => (
          <span
            // Position is the identity here: oldest to newest, states repeat.
            key={`${index}:${state}`}
            className={`rounded-full ${DOT[state].className} ${index === states.length - 1 ? "size-2" : "size-1.5 opacity-70"}`}
          />
        ))}
      </TooltipTrigger>
      <TooltipContent
        sideOffset={6}
        className="grid gap-0.5 rounded-md border border-border bg-card px-2 py-1.5 text-xs shadow-md"
      >
        <span className="font-medium text-foreground">Last {states.length} runs of this test</span>
        <span className="text-muted-foreground">Oldest → newest (this run) · {summary}</span>
      </TooltipContent>
    </Tooltip>
  );
}

/** Each run's trailing history (up to `size`, ending at the run) per Test. */
export function runHistoryByRun<
  T extends { id: string; testId?: string; batchId?: string; queuedAt: number },
>(
  runs: readonly T[],
  stateOf: (run: T) => RunState,
  time: (run: T) => number,
  size = 8,
): ReadonlyMap<string, RunState[]> {
  const byTest = new Map<string, T[]>();
  for (const run of runs) {
    if (!run.testId || run.batchId) continue;
    byTest.set(run.testId, [...(byTest.get(run.testId) ?? []), run]);
  }
  const result = new Map<string, RunState[]>();
  for (const list of byTest.values()) {
    const ordered = [...list].sort((a, b) => time(a) - time(b));
    ordered.forEach((run, index) => {
      result.set(run.id, ordered.slice(Math.max(0, index - size + 1), index + 1).map(stateOf));
    });
  }
  return result;
}
