import { useMemo, useState } from "react";
import { ReportVideoInspector } from "../components/report-video-inspector";
import { videoSteps, type VideoStep } from "../data/run-report-media";
import type { ProductRunReportOverview, ReportVideoMedia } from "../data/run-report-model";

export function RunVideoPanel({
  report,
  video,
  selectedStepIndex,
  onSelectStep,
}: {
  report: ProductRunReportOverview;
  video: ReportVideoMedia;
  selectedStepIndex?: number;
  onSelectStep?(index: number): void;
}) {
  const timeline = report.timeline.length
    ? report.timeline
    : (report.traceSteps ?? report.timeline);
  const steps = useMemo(() => videoSteps(timeline, video.clock), [timeline, video.clock]);
  const [seekRequest, setSeekRequest] = useState<VideoStep | undefined>(() =>
    selectedStepIndex === undefined
      ? undefined
      : steps.find((step) => step.id === timeline[selectedStepIndex]?.id),
  );
  const [activeId, setActiveId] = useState<string>();
  return (
    <div className="grid min-h-0 gap-4 overflow-auto p-4 md:grid-cols-[minmax(0,2fr)_minmax(12rem,1fr)]">
      <ReportVideoInspector
        video={video}
        diagnostics={report.diagnostics}
        steps={steps}
        seekRequest={seekRequest}
        onActiveStep={(id) => {
          if (id === activeId) return;
          setActiveId(id);
          const index = timeline.findIndex((step) => step.id === id);
          if (index >= 0 && index !== selectedStepIndex) onSelectStep?.(index);
        }}
      />
      {steps.length ? (
        <ol aria-label="Recorded steps" className="min-h-0 overflow-y-auto">
          {steps.map((step) => (
            <li key={step.id}>
              <button
                type="button"
                aria-current={step.id === activeId ? "step" : undefined}
                className="flex min-h-10 w-full items-center gap-3 rounded-md px-3 py-2 text-left text-sm hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring aria-[current=step]:bg-accent"
                onClick={() => setSeekRequest({ ...step })}
              >
                <span className="text-xs text-muted-foreground tabular-nums">
                  {Math.floor(step.startMs / 60_000)}:
                  {String(Math.floor(step.startMs / 1_000) % 60).padStart(2, "0")}
                </span>
                {step.title}
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  );
}
