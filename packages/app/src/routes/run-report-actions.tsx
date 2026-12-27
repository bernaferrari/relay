/** @jsxImportSource react */
import { Button } from "@relay/ui-react/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@relay/ui-react/components/dialog";
import { Link } from "@tanstack/react-router";
import { MoreHorizontal } from "lucide-react";
import { useState } from "react";

import { RawEvidenceDisclosure } from "./raw-evidence-disclosure";
import type { RunProductService } from "../data/run-product-service";
import { RunReviewControls } from "./run-review-controls";
import { RunReplayAction } from "./run-replay";
import { RunEvidenceExport, RunWalkthroughExport } from "./run-evidence-export";

type RunReport = Awaited<ReturnType<RunProductService["getReport"]>>;

export function RunReportActions({
  report,
  testId,
  runService,
  embedded,
}: {
  report: RunReport;
  testId?: string;
  runService: RunProductService;
  embedded: boolean;
}) {
  const [rawEvidenceOpen, setRawEvidenceOpen] = useState(false);
  const [runDialog, setRunDialog] = useState<
    "review" | "configuration" | "export" | "walkthrough" | null
  >(null);

  return (
    <>
      <Dialog open={rawEvidenceOpen} onOpenChange={setRawEvidenceOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          <DialogTitle>Raw event log</DialogTitle>
          <DialogDescription>Saved technical evidence for this run.</DialogDescription>
          <RawEvidenceDisclosure
            runId={report.runId}
            runService={runService}
            open={rawEvidenceOpen}
            onOpenChange={setRawEvidenceOpen}
          />
        </DialogContent>
      </Dialog>
      <Dialog
        open={runDialog === "configuration"}
        onOpenChange={(open) => {
          if (!open) setRunDialog(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Recorded configuration</DialogTitle>
          <DialogDescription>Environment saved with this run.</DialogDescription>
          <dl className="grid gap-x-8 gap-y-4 px-1 py-3 sm:grid-cols-2">
            {[
              ["Device", report.targetName],
              ["Account", report.executionContext?.account ?? "Not recorded"],
              ["Build", report.executionContext?.buildId],
              ["Saved setup ID", report.executionContext?.targetProfileId],
              ["Source revision", report.executionContext?.sourceRevision],
              ["Viewport", report.executionContext?.viewport],
              ["Language", report.executionContext?.locale],
            ]
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <div key={label} className="min-w-0">
                  <dt className="text-xs text-muted-foreground">{label}</dt>
                  <dd className="mt-1 break-words text-sm">{value}</dd>
                </div>
              ))}
            {report.executionContext?.browser ? (
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted-foreground">Browser</dt>
                <dd className="mt-1 break-words font-mono text-xs">
                  {report.executionContext.browser}
                </dd>
              </div>
            ) : null}
          </dl>
        </DialogContent>
      </Dialog>
      <RunReviewControls
        runId={report.runId}
        service={runService}
        open={runDialog === "review"}
        onOpenChange={(open) => {
          if (!open) setRunDialog(null);
        }}
      />
      <Dialog
        open={runDialog === "walkthrough"}
        onOpenChange={(open) => {
          if (!open) setRunDialog(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Download walkthrough</DialogTitle>
          <DialogDescription>
            A step-by-step walkthrough of this run you can share and open without Relay.
          </DialogDescription>
          {runService.exportWalkthrough ? (
            <RunWalkthroughExport
              runId={report.runId}
              exportWalkthrough={runService.exportWalkthrough}
            />
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog
        open={runDialog === "export"}
        onOpenChange={(open) => {
          if (!open) setRunDialog(null);
        }}
      >
        <DialogContent>
          <DialogTitle>Download all files</DialogTitle>
          <DialogDescription>Screenshots, video, and logs from this run.</DialogDescription>
          {runService.exportEvidence ? (
            <RunEvidenceExport runId={report.runId} exportEvidence={runService.exportEvidence} />
          ) : null}
        </DialogContent>
      </Dialog>
      {embedded ? (
        <Button
          nativeButton={false}
          render={<Link to="/runs/$runId" params={{ runId: report.runId }} />}
          variant="ghost"
          size="sm"
        >
          Review result
        </Button>
      ) : null}
      {report.codeExecution?.harness === "playwright" ? (
        <span
          className="max-w-60 truncate text-sm text-muted-foreground"
          title={report.codeExecution.sourceFile}
        >
          {report.codeExecution.sourceFile ?? "Playwright"}
        </span>
      ) : report.codeExecution ? (
        <Button
          nativeButton={false}
          variant="outline"
          render={<Link to="/tests" search={{ e2eProject: report.codeExecution.projectId }} />}
        >
          Open project
        </Button>
      ) : !embedded && report.outcome === "harness-failure" ? (
        <RunReplayAction
          report={report}
          runService={runService}
          // Running again is the next step after a setup problem; it stays the primary button.
          variant="default"
          label="Run again"
        />
      ) : testId || embedded ? null : (
        <RunReplayAction report={report} runService={runService} />
      )}
      {!embedded &&
      !report.captureReview?.items.length &&
      (runService.compareVisual || runService.review) ? (
        <Button variant="outline" size="sm" onClick={() => setRunDialog("review")}>
          Review screenshots
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button variant="ghost" size={embedded ? "sm" : "default"} />}
          aria-label="More run actions"
        >
          <MoreHorizontal className="size-4" aria-hidden="true" /> More
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {!embedded && testId ? (
            <DropdownMenuItem
              render={<Link to="/tests/$testId" params={{ testId }} search={{ setup: "run" }} />}
            >
              Change run settings…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => setRawEvidenceOpen(true)}>
            Raw event log
          </DropdownMenuItem>
          {runService.review || runService.compareVisual ? (
            <DropdownMenuItem onClick={() => setRunDialog("review")}>
              Compare with reference…
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onClick={() => setRunDialog("configuration")}>
            Run details
          </DropdownMenuItem>
          {runService.exportWalkthrough ? (
            <DropdownMenuItem onClick={() => setRunDialog("walkthrough")}>
              Download walkthrough
            </DropdownMenuItem>
          ) : null}
          {runService.exportEvidence ? (
            <DropdownMenuItem onClick={() => setRunDialog("export")}>
              Download all files
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
