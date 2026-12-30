import { useMemo, useState, useCallback } from "react";
import { Link, useRouteContext } from "@tanstack/react-router";
import { ArrowUpRight, FileCode, Play, LoaderCircle, Camera } from "lucide-react";
import type { E2EExecution, E2EProject } from "@relay/protocol";
import { CaseOptions, type Launch } from "./project-launch";
import { initialTarget } from "./history";
import { FlowMap } from "./flow-map";
import { projectCases, projectRuns } from "./project";
import { createE2EProjectService } from "../data/e2e-project-service";
import { createMapProductService } from "../data/map-product-service";

export default function ProjectMap({
  project,
  reviewCase,
  active,
  saved,
  choose,
  close,
  run,
  stop,
  stopping,
  source,
  grouped,
  disabled,
  loading,
  error,
}: {
  project: E2EProject;
  reviewCase?: string;
  active?: E2EExecution;
  saved: E2EExecution[];
  choose: (id: string) => void;
  close: () => void;
  run: (request: Launch) => void;
  stop: () => void;
  stopping: boolean;
  source: (file: string) => void;
  grouped: Set<string>;
  disabled: boolean;
  loading: boolean;
  error?: string;
}) {
  const [planned, setPlanned] = useState(false);
  const busy = active && (active.status === "running" || active.status === "importing");
  const shown = planned && !busy ? undefined : active;
  const cases = useMemo(() => projectCases(project, shown), [project, shown]);
  const { queryClient, platform } = useRouteContext({ from: "__root__" });
  const loadMovie = useMemo(() => createE2EProjectService(platform).movie, [platform]);
  const loadFrame = useMemo(() => createMapProductService(platform).loadScreenshot, [platform]);
  const runs = useMemo(() => projectRuns(project, saved, active), [project, saved, active]);
  const read = useCallback(
    async (id: string) => {
      const { execution } = await queryClient.fetchQuery({
        queryKey: ["e2e-projects", "execution", id],
        queryFn: () => createE2EProjectService(platform).execution(id),
        staleTime: 15_000,
        retry: false,
      });
      if (execution.id !== id || execution.projectId !== project.id) throw Error("Run unavailable");
      return projectCases(project, execution);
    },
    [platform, project, queryClient],
  );
  return (
    <>
      {error && (
        <p role="alert" className="px-5 py-2 text-sm text-destructive">
          {error}
        </p>
      )}
      {busy && (
        <p role="status" className="flex items-center gap-2 bg-muted px-5 py-2 text-xs">
          <LoaderCircle className="size-4 animate-spin motion-reduce:animate-none" />
          {active.status === "running" ? "Running" : "Importing"} {active.activeSteps?.join(" · ")}
          {active.status === "running" && (
            <button
              type="button"
              disabled={stopping}
              className="ml-auto cursor-pointer font-medium"
              onClick={stop}
            >
              Stop run
            </button>
          )}
        </p>
      )}
      <FlowMap
        key={project.id}
        initialReview={reviewCase ? initialTarget(runs, cases, undefined, reviewCase) : undefined}
        name={project.name}
        logo="/relay-icon.png"
        cases={cases}
        onClose={close}
        history={
          runs.length
            ? {
                runs,
                current: shown?.id,
                quarantine: project.quarantine,
                overview: "Planned paths",
                read,
                loadFrame,
                loadMovie,
                busy,
                loading,
                select: (id) => {
                  setPlanned(!id);
                  if (id) choose(id);
                },
              }
            : undefined
        }
        caseActions={(item) => {
          const test = project.tests.find((t) => t.id === item.id)!;
          return (
            <>
              {item.runId && (
                <Link to="/runs/$runId" params={{ runId: item.runId }}>
                  Open run <ArrowUpRight size={14} />
                </Link>
              )}
              <button type="button" onClick={() => source(test.file)}>
                <FileCode size={14} />
                Source
              </button>
              {test.disposition === "run" && test.kind !== "setup" && !grouped.has(test.id) && (
                <>
                  <button
                    type="button"
                    data-slot="flow-run-primary"
                    disabled={disabled}
                    onClick={() => {
                      setPlanned(false);
                      run({ testId: test.id });
                    }}
                  >
                    <Play size={14} />
                    Run test
                  </button>
                  {test.background || test.desktopTrace ? (
                    <CaseOptions
                      test={test}
                      disabled={disabled}
                      launch={(options) => {
                        setPlanned(false);
                        run(options);
                      }}
                    />
                  ) : (
                    test.captureSteps && (
                      <button
                        disabled={disabled}
                        type="button"
                        title="Save window images with this run. They may include private content."
                        onClick={() => {
                          setPlanned(false);
                          run({ testId: test.id, captureSteps: true });
                        }}
                      >
                        <Camera size={14} /> Run with screenshots
                      </button>
                    )
                  )}
                </>
              )}
            </>
          );
        }}
      />
    </>
  );
}
