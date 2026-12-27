import { useState } from "react";
import { firstStepDifference } from "@relay/product/investigation";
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
  through,
}: {
  through?: number;
  report: ProductRunReportOverview;
  service: RunProductService;
  label: string;
}) {
  const trace = report.traceSteps?.length ? report.traceSteps : report.timeline;
  const failure = trace.findIndex((item) => item.state === "failed" || item.state === "blocked");
  const step = trace
    .slice(0, through ?? (failure < 0 ? trace.length : failure + 1))
    .reverse()
    .find((item) => item.framePaths?.length || item.beforeFramePath);
  const selected = through ? trace[through - 1] : undefined;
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
        {through ? (
          <span className="block text-sm font-normal wrap-anywhere">
            {selected ? selected.title + " · " + selected.state : "No step recorded here"}
          </span>
        ) : null}
        {step && (step !== selected || !step.framePaths?.length) ? (
          <span className="block text-xs font-normal wrap-anywhere text-muted-foreground">
            {step.framePaths?.length ? "Capture · " : "Before · "}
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

type ComparisonProps = {
  previous: string;
  later?: boolean;
  report: ProductRunReportOverview | string;
  service: RunProductService;
};

export function RunComparison(props: ComparisonProps) {
  return (
    <Dialog>
      <DialogTrigger render={<Button size="sm" variant="outline" />}>Compare runs</DialogTrigger>
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-5xl">
        <DialogTitle>Compare runs</DialogTitle>
        <DialogDescription>
          Compare the recorded steps in order. Each image shows the latest capture up to the
          selected step.
        </DialogDescription>
        <Screens {...props} />
      </DialogContent>
    </Dialog>
  );
}

const differenceLabels = {
  length: "One trace ends earlier",
  step: "Different steps",
  outcome: "Different outcomes",
  expectation: "Different expectations",
  observation: "Different observations",
};

function traceSteps(report: ProductRunReportOverview) {
  const trace = report.traceSteps?.length ? report.traceSteps : report.timeline;
  const authored = new Map(report.stepEvidence?.map((step) => [step.traceStepId, step.testStepId]));
  return trace.map((step) => ({
    id: authored.get(step.id),
    kind: step.phase,
    title: step.title,
    status: step.state,
    expected: step.expected,
    saw: step.expected ? step.observed : undefined,
  }));
}

function Screens({ previous, report, service, later }: ComparisonProps) {
  const [showEnd, setShowEnd] = useState(false);
  const prior = useQuery({
    queryKey: runQueryKeys.report(previous),
    queryFn: () => service.getReport(previous),
    staleTime: 60000,
    retry: 1,
  });
  const id = typeof report === "string" ? report : report.runId;
  const selected = useQuery({
    queryKey: runQueryKeys.report(id),
    queryFn: () => service.getReport(id),
    enabled: typeof report === "string",
    staleTime: 60000,
    retry: 1,
  });
  const current = typeof report === "string" ? selected.data : report;
  if (!prior.data || !current) {
    if (prior.isError || selected.isError)
      return (
        <Button
          variant="outline"
          onClick={() => {
            if (prior.isError) void prior.refetch();
            if (selected.isError && !current) void selected.refetch();
          }}
        >
          Retry comparison
        </Button>
      );
    return <p role="status">Loading reports…</p>;
  }
  const diff = firstStepDifference(traceSteps(prior.data), traceSteps(current));
  const through = showEnd ? undefined : diff?.position;
  return (
    <>
      {diff ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-y py-3">
          <div aria-live="polite">
            <p className="text-sm font-medium">
              {through
                ? "First recorded difference · Step " + through
                : "Last captures through each stopping point"}
            </p>
            {through ? (
              <p className="text-xs text-muted-foreground">{differenceLabels[diff.reason]}</p>
            ) : null}
          </div>
          <Button variant="outline" size="sm" onClick={() => setShowEnd(!showEnd)}>
            {through ? "Show last captures" : "Show first difference"}
          </Button>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          No step difference could be identified. Showing the last captures.
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2">
        <LastScreen
          label={later ? "Later pass" : "Previous pass"}
          report={prior.data}
          service={service}
          through={through}
        />
        <LastScreen label="This run" report={current} service={service} through={through} />
      </div>
    </>
  );
}
