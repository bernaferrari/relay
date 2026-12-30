import { Button } from "@relay/ui-react/components/button";
import { Play, Pause, ChevronLeft, ChevronRight } from "lucide-react";
import type { RunTimeline } from "./run-timeline";

type Playback =
  | { kind: "captures"; index: number; count: number; select(index: number): void }
  | {
      kind: "steps";
      index: number;
      count: number;
      select(index: number): void;
      timeline: RunTimeline;
      playing: boolean;
      toggle(): void;
    };

export function RunPlaybackBar(playback: Playback) {
  const { index, count, select } = playback;
  const showingCapture = playback.kind === "captures";
  const { previousFailure, nextFailure } =
    playback.kind === "steps"
      ? playback.timeline
      : { previousFailure: undefined, nextFailure: undefined };
  return (
    <div className="flex min-h-12 shrink-0 flex-wrap items-center justify-between gap-2 px-4 text-xs text-muted-foreground">
      <span>
        {playback.kind === "captures"
          ? `Screenshot ${index + 1} of ${count}`
          : playback.timeline.label}
      </span>
      <div
        className="flex shrink-0 items-center gap-1"
        aria-label={showingCapture ? "Capture navigation" : "Step playback"}
      >
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={showingCapture ? "Previous screenshot" : "Previous step"}
          disabled={index <= 0}
          onClick={() => select(index - 1)}
        >
          <ChevronLeft />
        </Button>
        {playback.kind === "steps" ? (
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={playback.toggle}
            aria-label={playback.playing ? "Pause step playback" : "Play steps"}
          >
            {playback.playing ? <Pause /> : <Play />}
          </Button>
        ) : null}
        <Button
          size="icon-sm"
          variant="ghost"
          aria-label={showingCapture ? "Next screenshot" : "Next step"}
          disabled={index >= count - 1}
          onClick={() => select(index + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
      {playback.kind === "steps" && playback.timeline.failureCount > 1 ? (
        <div className="flex items-center gap-1" aria-label="Failure navigation">
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Previous failure"
            disabled={previousFailure === undefined}
            onClick={() => {
              if (previousFailure !== undefined) select(previousFailure);
            }}
          >
            <ChevronLeft />
          </Button>
          <span className="text-xs">Failures</span>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label="Next failure"
            disabled={nextFailure === undefined}
            onClick={() => {
              if (nextFailure !== undefined) select(nextFailure);
            }}
          >
            <ChevronRight />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
