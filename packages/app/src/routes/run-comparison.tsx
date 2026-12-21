import { useQuery } from "@tanstack/react-query";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogTrigger,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@relay/ui-react/components/dialog";
import type { ProductRunReportOverview, RunProductService } from "../data/run-product-service";
import { runQueryKeys } from "../data/run-queries";
import { useBlobUrl } from "./run-story";

function LastScreen({
  report,
  service,
  label,
}: {
  report: ProductRunReportOverview;
  service: RunProductService;
  label: string;
}) {
  const trace = report.traceSteps?.length ? report.traceSteps : report.timeline;
  const failure = trace.findIndex((item) => item.state === "failed" || item.state === "blocked");
  const step = trace
    .slice(0, failure < 0 ? trace.length : failure + 1)
    .reverse()
    .find((item) => item.framePaths?.length || item.beforeFramePath);
  const path = step?.framePaths?.at(-1) ?? step?.beforeFramePath;
  const media = report.evidence
    .find((section) => section.id === "screenshot")
    ?.items.find((item) => item.id === path)?.media;
  const direct =
    media && !media.load && /^(?:data:image\/|blob:|\/(?!\/))/u.test(media.src)
      ? media.src
      : undefined;
  const frame = useQuery({
    queryKey: ["run-story", "frame", report.runId, path],
    queryFn: () => (media?.load ? media.load() : service.loadFrame!(report.runId, path!)),
    enabled: Boolean(!direct && (media?.load || (service.loadFrame && path))),
    staleTime: Infinity,
    retry: 1,
  });
  const blob = useBlobUrl(frame.data);
  const url = direct ?? blob;
  return (
    <figure className="grid min-w-0 content-start gap-2">
      <figcaption className="text-sm font-medium">
        {label}
        {step ? (
          <span className="block text-xs font-normal text-muted-foreground">
            {step.framePaths?.length ? "" : "Before · "}
            {step.title}
          </span>
        ) : null}
      </figcaption>
      {url ? (
        <img
          className="max-h-[55vh] w-full rounded-md border object-contain"
          src={url}
          alt={label}
        />
      ) : frame.isError ? (
        <Button variant="outline" onClick={() => void frame.refetch()}>
          Retry screenshot
        </Button>
      ) : (
        <p role="status" className="text-sm">
          {frame.isLoading ? "Loading screenshot…" : "No saved screenshot"}
        </p>
      )}
    </figure>
  );
}

export function RunComparison({
  previous,
  report,
  service,
}: {
  previous: string;
  report: ProductRunReportOverview;
  service: RunProductService;
}) {
  return (
    <Dialog>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>Compare runs</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-5xl">
        <DialogTitle>Compare runs</DialogTitle>
        <DialogDescription>
          Last saved screens through the stopping point of each run. The two runs may have reached
          different steps.
        </DialogDescription>
        <Screens previous={previous} report={report} service={service} />
      </DialogContent>
    </Dialog>
  );
}

function Screens({
  previous,
  report,
  service,
}: {
  previous: string;
  report: ProductRunReportOverview;
  service: RunProductService;
}) {
  const prior = useQuery({
    queryKey: runQueryKeys.report(previous),
    queryFn: () => service.getReport(previous),
    staleTime: 60000,
    retry: 1,
  });
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {prior.data ? (
        <LastScreen label="Previous pass" report={prior.data} service={service} />
      ) : prior.isError ? (
        <Button variant="outline" onClick={() => void prior.refetch()}>
          Retry previous report
        </Button>
      ) : (
        <p role="status">Loading previous report…</p>
      )}
      <LastScreen label="This run" report={report} service={service} />
    </div>
  );
}
