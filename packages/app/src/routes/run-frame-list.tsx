import { Button } from "@relay/ui-react/components/button";
import { ReportImage } from "../components/report-image";
import {
  framePathsForTraceStep,
  type ProductRunReportOverview,
  type ReportEvidenceItem,
} from "../data/run-product-service";

export function RunFrameList({
  report,
  listedFrames,
  selectedCapture,
  setSelectedCapture,
  missing,
}: {
  report: ProductRunReportOverview;
  listedFrames: readonly ReportEvidenceItem[];
  selectedCapture: number;
  setSelectedCapture(index: number): void;
  missing: boolean;
}) {
  const failurePaths = report.timeline
    .filter((step) => step.state === "failed")
    .flatMap((step) => {
      const paths = framePathsForTraceStep(report.stepEvidence, step.id, step.index);
      return paths.length ? paths : (step.framePaths ?? []);
    });
  const primary = listedFrames.findIndex((item) => item.tone === "critical");
  const failureFrame =
    primary >= 0
      ? primary
      : (failurePaths
          .reverse()
          .map((id) => listedFrames.findIndex((frame) => frame.id === id))
          .find((index) => index >= 0) ?? -1);
  return (
    <div className="p-2">
      <p className="px-3 py-2 text-xs text-muted-foreground">
        {missing
          ? "No planned screenshots were captured. These images were saved during the run."
          : "All screenshots saved during this run."}
      </p>
      {failureFrame >= 0 && failureFrame !== selectedCapture && missing ? (
        <Button variant="ghost" size="sm" onClick={() => setSelectedCapture(failureFrame)}>
          Show failure screenshot
        </Button>
      ) : null}
      <ul className="grid list-none gap-1">
        {listedFrames.map((item, index) => (
          <li key={item.id}>
            <button
              type="button"
              aria-pressed={index === selectedCapture}
              className={`flex min-h-20 w-full cursor-pointer items-center gap-3 rounded-md p-3 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-ring ${index === selectedCapture ? "bg-accent ring-1 ring-inset ring-border" : ""}`}
              onClick={() => setSelectedCapture(index)}
            >
              {item.media ? (
                <ReportImage
                  media={item.media}
                  alt=""
                  className="h-16 w-20 rounded-sm object-contain"
                  loading="lazy"
                />
              ) : null}
              <span className="grid min-w-0 gap-1">
                <span className="text-sm font-medium">{item.title}</span>
                <span className="text-xs text-foreground">
                  {index === failureFrame
                    ? "At failure"
                    : item.phase === "before"
                      ? "Before step"
                      : item.phase === "after"
                        ? "After step"
                        : `Capture ${index + 1}`}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
