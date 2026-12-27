/** @jsxImportSource react */
import { ContextBackLink } from "../components/context-back-link";
import { TestWorkspaceHeader } from "../components/test-workspace";
import { ApiError } from "@relay/client";
import { Button } from "@relay/ui-react/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@relay/ui-react/components/popover";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@relay/ui-react/components/dropdown-menu";
import { Link, useRouteContext } from "@tanstack/react-router";
import { useState } from "react";
import { ChevronDown, ChevronLeft, History, MoreHorizontal, Play } from "lucide-react";
import type { MouseEvent, ReactNode, RefObject } from "react";

function CopyTestFiles({
  testId,
  appMapId,
  browserRecording,
}: {
  testId: string;
  appMapId?: string;
  browserRecording: boolean;
}) {
  const { testEditorService } = useRouteContext({ from: "__root__" });
  const [feedback, setFeedback] = useState<{
    state: "pending" | "copied" | "error";
    message: string;
  }>();
  const pending = feedback?.state === "pending";
  const { getYaml } = testEditorService;
  if (!getYaml) return null;

  async function copy(portable: boolean) {
    if (pending || !getYaml) return;
    setFeedback({ state: "pending", message: "Preparing test file…" });
    let yaml: string;
    try {
      yaml = portable ? await getYaml(testId, appMapId, true) : await getYaml(testId, appMapId);
    } catch (error) {
      const unsupported = portable && error instanceof ApiError && error.status === 409;
      setFeedback({
        state: "error",
        message: unsupported
          ? "This recording needs its original workspace. Use Copy as test file (YAML) to keep those references."
          : "Couldn’t export this test. Check your Relay server and try again.",
      });
      return;
    }
    try {
      await navigator.clipboard.writeText(yaml);
      setFeedback({
        state: "copied",
        message: portable
          ? "Copied portable YAML. Importing it creates a separate test."
          : "Copied test file.",
      });
    } catch {
      setFeedback({
        state: "error",
        message: "Couldn’t copy the file. Allow clipboard access and try again.",
      });
    }
  }

  return (
    <>
      <DropdownMenuItem closeOnClick={false} disabled={pending} onClick={() => void copy(false)}>
        Copy as test file (YAML)
      </DropdownMenuItem>
      {browserRecording ? (
        <DropdownMenuItem closeOnClick={false} disabled={pending} onClick={() => void copy(true)}>
          Copy portable YAML
        </DropdownMenuItem>
      ) : null}
      {feedback ? (
        <p
          role={feedback.state === "error" ? "alert" : "status"}
          className="px-1.5 py-1 text-xs leading-normal text-muted-foreground"
        >
          {feedback.message}
        </p>
      ) : null}
    </>
  );
}

export function TestWorkspaceActions({
  testId,
  appMapId,
  testName,
  testPresent,
  browserRecording,
  inPlan,
  activeRun,
  attachedRunId,
  liveRunId,
  startPending,
  refreshingDocument,
  onOpenDetails,
  configurationLabel,
  configurationName,
  profileBlocked,
  onRun,
  settingsOpen,
  onSettingsOpen,
  configurationTriggerRef,
  runSettings,
  hasRecentRuns,
  onHistoryOpen,
  meta,
}: {
  testId: string;
  appMapId?: string;
  testName?: string;
  testPresent: boolean;
  browserRecording: boolean;
  inPlan: boolean;
  activeRun: boolean;
  attachedRunId?: string;
  liveRunId?: string;
  startPending: boolean;
  refreshingDocument: boolean;
  onOpenDetails?(): void;
  configurationLabel: string;
  configurationName: string;
  profileBlocked: boolean;
  onRun(event: MouseEvent<HTMLButtonElement>): void;
  settingsOpen: boolean;
  onSettingsOpen(open: boolean | ((current: boolean) => boolean)): void;
  configurationTriggerRef: RefObject<HTMLButtonElement | null>;
  runSettings: ReactNode;
  hasRecentRuns: boolean;
  onHistoryOpen(): void;
  /** The latest result, shown beside Run; it links to the full report. */
  meta?: ReactNode;
}) {
  const hasTargetName = configurationName !== "Run settings";
  return (
    <TestWorkspaceHeader
      title={testName ?? "Test"}
      context={
        !inPlan ? (
          <ContextBackLink
            fallback={
              <Link
                to="/tests"
                search={{ app: appMapId }}
                className="inline-flex items-center gap-1 hover:text-foreground"
              >
                <ChevronLeft className="size-4" aria-hidden="true" /> Tests
              </Link>
            }
          />
        ) : undefined
      }
      actions={
        <>
          {/* The latest result sits beside Run: what happened, then what to do next. */}
          {meta ? <div className="mr-1 flex min-w-0 items-center">{meta}</div> : null}
          {hasRecentRuns ? (
            <Button
              variant="ghost"
              size="sm"
              aria-label="Run history"
              title="Run history"
              onClick={onHistoryOpen}
            >
              <History aria-hidden="true" />
              <span className="hidden lg:inline">History</span>
            </Button>
          ) : null}
          {/* Recording more steps lives in the step list's Add step menu. */}
          {activeRun && (liveRunId || attachedRunId) ? (
            <Button
              nativeButton={false}
              render={<Link to="/runs/$runId" params={{ runId: (liveRunId ?? attachedRunId)! }} />}
              size="sm"
            >
              View live run
            </Button>
          ) : (
            // One split button: run now, or open the chevron to choose where it runs.
            <div className="flex items-center" role="group" aria-label="Run">
              <Button
                size="sm"
                segment={testPresent ? "start" : "standalone"}
                onClick={onRun}
                disabled={startPending || refreshingDocument}
                title={configurationLabel}
                aria-description={configurationLabel}
              >
                <Play aria-hidden="true" />
                {startPending ? "Starting…" : profileBlocked ? "Fix setup" : "Run"}
              </Button>
              {testPresent ? (
                <Popover open={settingsOpen} onOpenChange={onSettingsOpen}>
                  <PopoverTrigger
                    // Switch both colors together when the target loads. Interpolating
                    // from white-on-blue to dark-on-white briefly hides the label.
                    render={
                      <Button
                        ref={configurationTriggerRef}
                        size={hasTargetName ? "sm" : "icon-sm"}
                        variant={hasTargetName ? "outline" : "default"}
                        segment={hasTargetName ? "end" : "end-primary"}
                        className={
                          hasTargetName
                            ? "-ml-px text-foreground transition-shadow"
                            : "transition-shadow"
                        }
                      />
                    }
                    aria-label={
                      hasTargetName ? `Run settings: ${configurationName}` : "Run settings"
                    }
                    aria-description={`Run settings: ${configurationLabel}`}
                    title={configurationLabel}
                  >
                    {/* Where it runs stays visible: the target is part of the decision. */}
                    {hasTargetName ? (
                      <>
                        <span className="sr-only">Run on</span>
                        <span className="max-w-56 truncate font-normal opacity-90">
                          {configurationName}
                        </span>
                      </>
                    ) : null}
                    <ChevronDown aria-hidden="true" />
                  </PopoverTrigger>
                  <PopoverContent
                    finalFocus={configurationTriggerRef}
                    align="end"
                    className="max-h-[min(640px,80dvh)] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto p-0"
                    aria-label="Run settings"
                  >
                    {runSettings}
                  </PopoverContent>
                </Popover>
              ) : null}
            </div>
          )}
          {testPresent || attachedRunId ? (
            <DropdownMenu>
              <DropdownMenuTrigger
                render={<Button variant="ghost" size="icon-sm" />}
                aria-label="More test actions"
              >
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                {attachedRunId ? (
                  <DropdownMenuItem
                    render={<Link to="/runs/$runId" params={{ runId: attachedRunId }} />}
                  >
                    Review result
                  </DropdownMenuItem>
                ) : null}
                {testPresent ? (
                  <CopyTestFiles
                    key={testId}
                    testId={testId}
                    appMapId={appMapId}
                    browserRecording={browserRecording}
                  />
                ) : null}
                {testPresent && onOpenDetails ? (
                  <DropdownMenuItem onClick={() => onOpenDetails()}>
                    Name and details
                  </DropdownMenuItem>
                ) : null}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </>
      }
    />
  );
}
