import { ScrollArea } from "@relay/ui-react/components/scroll-area";
import { Check, Circle, CircleAlert } from "lucide-react";
import { type ReactNode } from "react";
import { timelineStateLabel } from "./run-workbench-presentation";
import { navigateTimeline, type RunTimeline } from "./run-timeline";

export function RunStepList({
  timeline,
  selectedStepIndex,
  onSelectStep,
  onToggleSetup,
  failureNotice,
}: {
  timeline: RunTimeline;
  selectedStepIndex: number;
  onSelectStep(index: number): void;
  onToggleSetup(): void;
  failureNotice?: ReactNode;
}) {
  const { setupCount, setupVisible, rows } = timeline;
  return (
    <aside className="flex min-h-0 min-w-0 flex-1 flex-col">
      <ScrollArea
        className="min-h-0 flex-1"
        viewportProps={{
          "aria-label": "Recorded steps",
          className: "overscroll-auto",
        }}
      >
        {timeline.canToggleSetup ? (
          <button
            type="button"
            className="mx-2 mt-2 flex min-h-10 items-center gap-2 rounded-md px-3 text-xs text-muted-foreground hover:bg-muted focus-visible:outline-2"
            aria-expanded={setupVisible}
            onClick={onToggleSetup}
          >
            {setupVisible ? "Hide setup" : "Show setup"}
            <span className="tabular-nums">{setupCount} steps</span>
          </button>
        ) : null}
        <ol data-slot="test-readable-steps" className="grid list-none gap-1 p-2 pb-4">
          {rows.map(({ item, index, number }, position) => {
            const Icon =
              item.state === "passed" || item.state === "recovered"
                ? Check
                : item.state === "failed"
                  ? CircleAlert
                  : Circle;
            return (
              <li key={item.id}>
                <button
                  type="button"
                  data-step-index={index}
                  aria-current={index === selectedStepIndex ? "step" : undefined}
                  aria-pressed={index === selectedStepIndex}
                  className={`relative grid min-h-12 w-full cursor-pointer grid-cols-[1rem_minmax(0,1fr)_1rem] items-center gap-3 rounded-md px-3 py-2.5 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring ${index === selectedStepIndex ? "bg-accent text-foreground ring-1 ring-inset ring-border" : "text-muted-foreground"}`}
                  onClick={() => onSelectStep(index)}
                  onKeyDown={(event) => {
                    const next = navigateTimeline(rows, position, event.key);
                    if (next === undefined) return;
                    event.preventDefault();
                    onSelectStep(next);
                    event.currentTarget
                      .closest("ol")
                      ?.querySelector<HTMLButtonElement>(`button[data-step-index="${next}"]`)
                      ?.focus();
                  }}
                >
                  <span className="text-xs tabular-nums">{number}</span>
                  <span className="min-w-0">
                    <strong className="flex items-center gap-2 text-sm font-medium leading-5">
                      <span>{item.title}</span>
                    </strong>
                    <span className="sr-only">{timelineStateLabel(item.state)}</span>
                  </span>
                  <Icon
                    aria-hidden="true"
                    className={`size-4 ${item.state === "failed" ? "text-destructive" : item.state === "passed" ? "text-success-foreground" : ""}`}
                  />
                </button>
                {index === selectedStepIndex &&
                item.state === "failed" &&
                index === timeline.lastFailure &&
                failureNotice ? (
                  <div className="pt-0.5">{failureNotice}</div>
                ) : null}
              </li>
            );
          })}
        </ol>
      </ScrollArea>
    </aside>
  );
}
