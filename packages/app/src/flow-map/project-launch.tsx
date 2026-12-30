import type { E2EProject } from "@relay/protocol";
import { Button } from "@relay/ui-react/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import { AppWindowMac, Camera, ChevronDown, Play, Video } from "lucide-react";

export type Launch = { testId?: string } & (
  | { captureSteps?: true; background?: never; desktopTrace?: true }
  | { captureSteps?: never; background: true; desktopTrace?: never }
);

function BackgroundTestPicker({
  tests,
  launch,
}: {
  tests: E2EProject["tests"];
  launch: (target: Launch) => void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <AppWindowMac />
        Run one test in background
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="w-80 max-w-(--available-width)">
        <DropdownMenuGroup>
          <DropdownMenuLabel>Choose one test</DropdownMenuLabel>
          {tests.map((test) => (
            <DropdownMenuItem
              key={test.id}
              onClick={() => launch({ testId: test.id, background: true })}
            >
              <span className="grid min-w-0 gap-0.5">
                <span className="wrap-anywhere">{test.titlePath.join(" / ")}</span>
                <span className="wrap-anywhere text-xs text-muted-foreground">
                  {test.target}
                  {test.agent !== "default" && " · " + test.agent}
                </span>
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuGroup>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

export function ProjectLaunch({
  project,
  grouped,
  disabled,
  starting,
  launch,
}: {
  project: E2EProject;
  grouped: ReadonlySet<string>;
  disabled: boolean;
  starting: boolean;
  launch: (target: Launch) => void;
}) {
  const available = project.tests.filter((t) => t.disposition === "run");
  const runnable = available.filter((t) => t.kind !== "setup");
  const capture = runnable.length > 0 && runnable.every((t) => t.captureSteps === true);
  const trace = runnable.length > 0 && runnable.every((t) => t.desktopTrace === true);
  const background = runnable.length > 0 && runnable.every((t) => t.background === true);
  const eligible = runnable.filter((t) => t.background === true && !grouped.has(t.id));
  const showBackground = background || eligible.length > 0;
  return (
    <div className="inline-flex items-center gap-1">
      <Button disabled={disabled || !available.length} onClick={() => launch({})}>
        <Play />
        {starting ? "Starting…" : "Run project"}
      </Button>
      {(capture || showBackground || trace) && (
        <DropdownMenu>
          <DropdownMenuTrigger
            disabled={disabled}
            render={
              <Button
                variant="outline"
                size="icon"
                aria-label="Project run options"
                title="Project run options"
              />
            }
          >
            <ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-80 max-w-(--available-width)">
            {capture && (
              <>
                <DropdownMenuItem onClick={() => launch({ captureSteps: true })}>
                  <Camera />
                  Run project with step screenshots
                </DropdownMenuItem>
                <p className="max-w-72 px-2 py-1 text-xs text-muted-foreground">
                  Window screenshots may include private content.
                </p>
              </>
            )}
            {trace && (
              <>
                <DropdownMenuItem
                  onClick={() =>
                    launch({ desktopTrace: true, ...(capture && { captureSteps: true as const }) })
                  }
                >
                  <Video />
                  Record diagnostic run
                </DropdownMenuItem>
                <p className="max-w-72 px-2 py-1 text-xs text-muted-foreground">
                  Saves private window video, app resource usage and control counts on this Mac.
                  Excluded from routine quality metrics.
                </p>
              </>
            )}
            {(capture || trace) && showBackground && <DropdownMenuSeparator />}
            {background && (
              <DropdownMenuItem onClick={() => launch({ background: true })}>
                <AppWindowMac />
                Run in background
              </DropdownMenuItem>
            )}
            {!background && eligible.length > 0 && (
              <BackgroundTestPicker tests={eligible} launch={launch} />
            )}
            {showBackground && (
              <p className="max-w-72 px-2 py-1 text-xs text-muted-foreground">
                Requires agent-desktop. Keep the Mac unlocked and the test app open behind another
                app. Background runs record checks and timings only. Covered windows can show stale
                images.
              </p>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  );
}

export function launchProject(
  service: Pick<
    ReturnType<typeof import("../data/e2e-project-service").createE2EProjectService>,
    "run"
  >,
  id: string,
  { testId, captureSteps, background, desktopTrace }: Launch,
) {
  if (desktopTrace) return service.run(id, testId, captureSteps, undefined, true);
  if (background) return service.run(id, testId, undefined, true);
  return captureSteps ? service.run(id, testId, true) : service.run(id, testId);
}

export function CaseOptions({
  test,
  disabled,
  launch,
}: {
  test: E2EProject["tests"][number];
  disabled: boolean;
  launch: (target: Launch) => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        disabled={disabled}
        aria-label="More ways to run this test"
        title="More ways to run this test"
        data-slot="case-run-options"
      >
        <ChevronDown size={16} />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-72 max-w-(--available-width)">
        {test.background && (
          <DropdownMenuItem onClick={() => launch({ testId: test.id, background: true })}>
            <AppWindowMac />
            <span>
              Run in background
              <small className="mt-0.5 block text-xs text-muted-foreground">
                Keep the unlocked test window behind another app.
              </small>
            </span>
          </DropdownMenuItem>
        )}
        {test.captureSteps && (
          <DropdownMenuItem onClick={() => launch({ testId: test.id, captureSteps: true })}>
            <Camera />
            <span>
              Run with screenshots
              <small className="mt-0.5 block text-xs text-muted-foreground">
                Saves a window image after each step.
              </small>
            </span>
          </DropdownMenuItem>
        )}
        {test.desktopTrace && (
          <DropdownMenuItem
            onClick={() =>
              launch({
                testId: test.id,
                desktopTrace: true,
                ...(test.captureSteps && { captureSteps: true as const }),
              })
            }
          >
            <Video />
            <span>
              Record diagnostic run
              <small className="mt-0.5 block text-xs text-muted-foreground">
                Saves private window video and resource usage on this Mac.
              </small>
            </span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
