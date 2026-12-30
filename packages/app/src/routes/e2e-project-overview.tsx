import { Button } from "@relay/ui-react/components/button";
import type { E2EExecution, E2EProject } from "@relay/protocol";
import { ChevronRight, FolderCode, History, Network } from "lucide-react";
import { StatusPill } from "../components/run-status";
import { libraryRowSurface } from "../components/library-row-styles";
import { latestCases, resultOutcome } from "./e2e-project-history";
import { relativeTime } from "./test-library-presentation";

type Destination = "project" | "history" | "map";
const inProgress = (run: E2EExecution) => run.status === "running" || run.status === "importing";
function result(run: E2EExecution, enabled: number) {
  if (inProgress(run)) return { label: "Running", color: "bg-primary" };
  if (run.status !== "complete") return { label: "Incomplete", color: "bg-warning" };
  if (run.upstreamStatus === "passed") {
    if (run.selectedCaseId) {
      // Older summaries can omit a case already seen in a more recent run.
      // When full details are present, require a linked pass for this case.
      const details = run.results ?? run.caseHistory;
      const selected = (details ?? run.latestCases)?.find(
        (row) => row.caseId === run.selectedCaseId && run.runIds.includes(row.runId),
      );
      const passed = selected
        ? resultOutcome(selected, run) === "passed"
        : !details && !run.latestCases?.length && run.runIds.length === 1;
      if (passed) return { label: "1 test passed", color: "bg-success" };
      return { label: "Partial run", color: "bg-warning" };
    }
    if (run.runIds.length < enabled) return { label: "Partial run", color: "bg-warning" };
    return { label: "Passed", color: "bg-success" };
  }
  if (run.upstreamStatus === "failed") return { label: "Failed", color: "bg-destructive" };
  return { label: run.upstreamStatus ?? "Incomplete", color: "bg-warning" };
}

export function ProjectOverview({
  project,
  history,
  testCount,
  found,
  preview,
  open,
  verdict,
}: {
  project: E2EProject;
  history: E2EExecution[];
  testCount: number;
  found: number;
  preview?: E2EProject["tests"];
  open: (destination: Destination, caseId?: string) => void;
  verdict: React.ReactNode;
}) {
  const latest = history[0];
  const enabled = project.tests.filter((t) => t.disposition === "run").length;
  const targets = [...new Set(project.tests.map((t) => t.target))];
  const outcome = latest && result(latest, enabled);
  const recent = history
    .slice(0, 12)
    .reverse()
    .map((item) => ({
      ...result(item, enabled),
      id: item.id,
      date: new Date(item.startedAt).toLocaleString(),
    }));
  const rows = preview?.length ? latestCases(preview.slice(0, 8), history).rows : [];
  return (
    <li className="@container">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3 @xl:px-4">
        <button
          type="button"
          className="group flex min-h-11 min-w-0 flex-1 basis-32 items-center gap-3 rounded-md text-left focus-visible:outline-ring"
          onClick={() => open("project")}
        >
          <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
            <FolderCode aria-hidden="true" className="size-5" />
          </span>
          <span className="grid min-w-0 gap-0.5">
            <span
              className="truncate text-sm font-semibold group-hover:text-primary"
              title={project.path}
            >
              {project.name}
            </span>
            <span className="truncate text-xs text-muted-foreground tabular-nums">
              {found < testCount ? `${found} of ` : ""}
              {testCount} {testCount === 1 ? "test" : "tests"}
              {targets.length ? " · " + targets.join(", ") : ""}
            </span>
          </span>
          <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        </button>
        {latest && (
          <button
            type="button"
            className="order-last flex min-h-11 min-w-0 flex-wrap items-center gap-3 rounded-md py-1 text-left focus-visible:outline-ring w-full justify-between @2xl:order-none @2xl:w-auto @2xl:justify-start"
            aria-label={"Open run history for " + project.name}
            onClick={() => open("history")}
          >
            <span className="grid gap-1.5">
              <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground tabular-nums">
                <History aria-hidden="true" className="size-3.5" />
                {history.length} {history.length === 1 ? "run" : "runs"}
              </span>
              <span
                className="flex gap-0.5"
                role="img"
                aria-label={"Recent runs, oldest first. " + recent.map((r) => r.label).join(", ")}
              >
                {recent.map((r) => (
                  <span
                    key={r.id}
                    className={"h-2 w-2 rounded-xs " + r.color}
                    title={r.date + " · " + r.label}
                  />
                ))}
              </span>
            </span>
            <span className="grid justify-items-end gap-1">
              {outcome?.label === "1 test passed" ? (
                <StatusPill state="passed" label={outcome.label} />
              ) : outcome?.label === "Incomplete" || outcome?.label === "Partial run" ? (
                <StatusPill state="review" label={outcome.label} />
              ) : (
                verdict
              )}
              <time
                dateTime={new Date(latest.startedAt).toISOString()}
                className="text-xs text-muted-foreground tabular-nums"
              >
                {relativeTime(latest.startedAt)}
              </time>
            </span>
          </button>
        )}
        <Button
          variant="outline"
          className="ml-auto"
          aria-label={"Open test map for " + project.name}
          onClick={() => open("map")}
        >
          <Network />
          Open map
        </Button>
      </div>
      {!!rows.length && (
        <div className="border-t">
          <div className="flex items-center justify-between bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground">
            <span>Test case</span>
            <span>Latest result</span>
          </div>
          <div className="divide-y divide-border/70">
            {rows.map(({ test, state, label, runId, startedAt }) => (
              <button
                key={test.id}
                type="button"
                className={`flex min-h-11 w-full items-center gap-3 px-4 py-2 text-left text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring ${libraryRowSurface}`}
                onClick={() => open(runId ? "map" : "project", runId ? test.id : undefined)}
              >
                <span className="min-w-0 flex-1 wrap-anywhere">
                  {test.titlePath.join(" › ")}
                  {(targets.length > 1 || test.agent !== "default") && (
                    <span className="ml-2 text-xs text-muted-foreground">
                      {test.target}
                      {test.agent !== "default" ? " · " + test.agent : ""}
                    </span>
                  )}
                </span>
                {startedAt !== undefined && (
                  <time
                    className="hidden text-xs text-muted-foreground tabular-nums @xl:block"
                    dateTime={new Date(startedAt).toISOString()}
                  >
                    {relativeTime(startedAt)}
                  </time>
                )}
                <StatusPill state={state} label={label} />
              </button>
            ))}
          </div>
          {preview && preview.length > rows.length && (
            <div className="border-t p-1 text-muted-foreground">
              <Button
                variant="ghost"
                className="h-9 w-full text-xs"
                onClick={() => open("project")}
              >
                View all {preview.length} cases
                <ChevronRight />
              </Button>
            </div>
          )}
        </div>
      )}
    </li>
  );
}
