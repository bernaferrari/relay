/** @jsxImportSource react */
import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Link, useRouteContext } from "@tanstack/react-router";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@relay/ui-react/components/dialog";
import { Field, FieldLabel, FieldError } from "@relay/ui-react/components/field";
import { Input } from "@relay/ui-react/components/input";
import {
  ChevronRight,
  FileCode,
  FolderCode,
  Play,
  RefreshCw,
  Square,
  Target,
  History,
  ArrowUpRight,
} from "lucide-react";
import { StatusPill, type RunState } from "../components/run-status";
import { ProjectRows, ProjectResults } from "./e2e-project-list";
import { latestCases } from "./e2e-project-history";
import { DesktopSuitePlanner } from "./desktop-suite-planner";
import { relativeTime } from "./test-library-presentation";
import { libraryRowSurface } from "../components/library-row-styles";
import { currentE2ERunnerVersion, type E2EProject, type E2EExecution } from "@relay/protocol";
import { createE2EProjectService } from "../data/e2e-project-service";

const busy = (e: E2EExecution) => e.status === "running" || e.status === "importing";

function Verdict({ execution }: { execution?: E2EExecution }) {
  if (!execution) return <StatusPill state="not-run" />;
  if (busy(execution))
    return (
      <StatusPill
        state="running"
        label={execution.status === "importing" ? "Importing" : "Running"}
      />
    );
  const verdicts: Record<string, RunState> = {
    passed: "passed",
    failed: "failed",
    blocked: "blocked",
    interrupted: "cancelled",
    cancelled: "cancelled",
    flaky: "review",
  };
  const status = execution.upstreamStatus;
  return (
    <StatusPill
      state={(status && verdicts[status]) || "blocked"}
      label={status ? status[0]?.toUpperCase() + status.slice(1) : "Interrupted"}
    />
  );
}

function caseSearchText(test: E2EProject["tests"][number]) {
  return [test.titlePath.join(" "), test.title, test.target, test.file, test.agent, test.id].join(
    " ",
  );
}

function matchingCount(project: E2EProject, search: string) {
  const all = project.name.toLocaleLowerCase().includes(search);
  return new Set(
    project.tests
      .filter((t) => all || caseSearchText(t).toLocaleLowerCase().includes(search))
      .map((t) => JSON.stringify([t.file, t.titlePath])),
  ).size;
}

const key = ["e2e-projects"] as const;
export function E2EProjectLibrary({
  open,
  onOpenChange,
  search,
  onCount,
  onMatchCount,
  visible = true,
  initialProjectId,
  onProjectClose,
}: {
  open: boolean;
  onOpenChange(value: boolean): void;
  search: string;
  onCount(count: number): void;
  onMatchCount?(count: number): void;
  visible?: boolean;
  initialProjectId?: string;
  onProjectClose(): void;
}) {
  const { platform, queryClient } = useRouteContext({ from: "__root__" });
  const service = useMemo(() => createE2EProjectService(platform), [platform]);
  const [path, setPath] = useState("");
  const [selected, setSelected] = useState<string | undefined>(initialProjectId);
  const [source, setSource] = useState<{ file: string; text: string }>();
  const [choice, setChoice] = useState<{ projectId: string; id: string }>();
  const projects = useQuery({
    queryKey: key,
    queryFn: service.list,
    staleTime: 15000,
    refetchInterval: (q) => (q.state.data?.executions.some(busy) ? 2500 : false),
    retry: false,
  });
  const current = projects.data?.projects.find((p) => p.id === selected);
  const timeline = useMemo(() => {
    const groups = new Map<string, E2EExecution[]>();
    for (const entry of projects.data?.executions ?? []) {
      const group = groups.get(entry.projectId) ?? [];
      group.push(entry);
      groups.set(entry.projectId, group);
    }
    for (const group of groups.values()) group.sort((a, b) => b.startedAt - a.startedAt);
    return groups;
  }, [projects.data?.executions]);
  const saved = selected ? (timeline.get(selected) ?? []) : [];
  const live = saved.find(busy);
  const executionId =
    live?.id ?? (choice?.projectId === selected ? choice?.id : undefined) ?? saved[0]?.id;
  const refreshLibrary = () => queryClient.invalidateQueries({ queryKey: key });
  const add = useMutation({
    mutationFn: () => service.open(path.trim()),
    retry: false,
    onSuccess: async ({ project }) => {
      await refreshLibrary();
      setSelected(project.id);
      setChoice(undefined);
      onOpenChange(false);
      setPath("");
    },
  });
  const refresh = useMutation({
    mutationFn: () => service.refresh(current!.id),
    retry: false,
    onSuccess: refreshLibrary,
  });
  const run = useMutation({
    mutationFn: (testId?: string) => service.run(current!.id, testId),
    retry: false,
    onSuccess: ({ execution }) => {
      queryClient.setQueryData([...key, "execution", execution.id], { execution });
      setChoice(execution);
      void refreshLibrary();
    },
  });
  const readSource = useMutation({
    mutationFn: (file: string) => service.source(current!.id, file),
    retry: false,
    onSuccess: setSource,
  });
  const active = useQuery({
    queryKey: [...key, "execution", executionId],
    queryFn: () => service.execution(executionId!),
    enabled: Boolean(executionId && selected),
    refetchInterval: (q) =>
      ["running", "importing"].includes(q.state.data?.execution.status ?? "") ? 750 : false,
    retry: false,
  });
  const stop = useMutation({
    mutationFn: () => service.cancel(executionId!),
    retry: false,
    onSuccess: () =>
      queryClient.invalidateQueries({ queryKey: [...key, "execution", executionId] }),
  });
  const retry = useMutation({
    mutationFn: () => service.retryImport(executionId!),
    retry: false,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: [...key, "execution", executionId] });
      await refreshLibrary();
      await queryClient.invalidateQueries({ queryKey: ["catalog"] });
    },
  });
  useEffect(() => {
    const items = projects.data?.projects ?? [];
    onCount(items.reduce((n, p) => n + matchingCount(p, ""), 0));
    onMatchCount?.(items.reduce((n, p) => n + matchingCount(p, search.toLocaleLowerCase()), 0));
  }, [projects.data, onCount, onMatchCount, search]);
  useEffect(() => {
    if (
      active.data?.execution.status === "complete" ||
      active.data?.execution.status === "import-incomplete"
    ) {
      void queryClient.invalidateQueries({ queryKey: ["catalog"] });
      void queryClient.invalidateQueries({ queryKey: ["review"] });
      void refreshLibrary();
    }
  }, [active.data?.execution.status, queryClient]);
  const error =
    add.error ||
    refresh.error ||
    run.error ||
    readSource.error ||
    stop.error ||
    retry.error ||
    active.error;
  const running = active.data?.execution ?? saved.find((e) => e.id === executionId);
  const cases = useMemo(
    () => latestCases(current?.tests ?? [], saved, active.data?.execution),
    [current?.tests, saved, active.data?.execution],
  );
  const grouped = useMemo(() => {
    const counts = new Map<string, number>();
    const key = (test: E2EProject["tests"][number]) =>
      JSON.stringify([test.target, test.agent, test.serialId]);
    const tests = current?.tests ?? [];
    for (const test of tests)
      if (test.serialId) counts.set(key(test), (counts.get(key(test)) ?? 0) + 1);
    return new Set(
      tests.filter((t) => t.serialId && (counts.get(key(t)) ?? 0) > 1).map((t) => t.id),
    );
  }, [current?.tests]);
  const disabled =
    refresh.isPending || run.isPending || Boolean(live || (running && busy(running)));
  const matches = (projects.data?.projects ?? []).filter(
    (p) =>
      !search ||
      p.name.toLocaleLowerCase().includes(search.toLocaleLowerCase()) ||
      matchingCount(p, search.toLocaleLowerCase()) > 0,
  );
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!add.isPending) onOpenChange(value);
        }}
      >
        <DialogContent showCloseButton={false} className="sm:max-w-md grid-cols-1">
          <DialogTitle>Import code tests</DialogTitle>
          <DialogDescription>
            Choose a trusted e2e {currentE2ERunnerVersion} project. Its tests and configuration run
            on this computer and can control browsers, desktop apps, and mobile devices.
          </DialogDescription>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              if (path.trim() && !add.isPending) add.mutate();
            }}
          >
            <Field>
              <FieldLabel htmlFor="e2e-project-folder">Project folder</FieldLabel>
              <Input
                id="e2e-project-folder"
                value={path}
                onChange={(event) => setPath(event.currentTarget.value)}
                placeholder="/absolute/path/to/project"
                disabled={add.isPending}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            {add.error ? <FieldError>{add.error.message}</FieldError> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={add.isPending}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!path.trim() || add.isPending}>
                {add.isPending ? "Discovering tests…" : "Trust project and open"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {visible && projects.error ? (
        <div role="alert" className="mt-4 flex items-center justify-between gap-2 text-sm">
          <span>Couldn’t load code projects.</span>
          <Button variant="outline" size="sm" onClick={() => void projects.refetch()}>
            Try again
          </Button>
        </div>
      ) : null}
      {visible && matches.length ? (
        <section className="mt-4" aria-label="e2e projects">
          <h2 className="mb-2 text-sm font-medium text-muted-foreground">Code projects</h2>
          <ul className="overflow-hidden divide-y divide-border rounded-xl border border-border bg-card">
            {matches.map((project) => {
              const testCount = matchingCount(project, "");
              const found = matchingCount(project, search.toLocaleLowerCase());
              const targets = [...new Set(project.tests.map((t) => t.target))];
              const latest = timeline.get(project.id)?.[0];
              return (
                <li key={project.id}>
                  <button
                    className={`flex min-h-16 w-full items-center gap-3 px-3 py-3 text-left focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring ${libraryRowSurface}`}
                    onClick={() => {
                      setSelected(project.id);
                      setChoice(undefined);
                      run.reset();
                      refresh.reset();
                      readSource.reset();
                      stop.reset();
                      retry.reset();
                    }}
                  >
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
                      <FolderCode aria-hidden="true" className="size-5" />
                    </span>
                    <span className="grid min-w-0 flex-1 gap-0.5">
                      <span className="truncate text-sm font-medium" title={project.path}>
                        {project.name}
                      </span>
                      <span className="truncate text-xs text-muted-foreground tabular-nums">
                        {found < testCount ? `${found} of ` : ""}
                        {testCount} {testCount === 1 ? "test" : "tests"}
                        {targets.length ? " · " + targets.join(", ") : ""}
                      </span>
                    </span>
                    {latest ? (
                      <time
                        dateTime={new Date(latest.startedAt).toISOString()}
                        className="hidden text-xs text-muted-foreground tabular-nums sm:block"
                      >
                        {relativeTime(latest.startedAt)}
                      </time>
                    ) : null}
                    {latest && !busy(latest) && latest.status !== "complete" ? (
                      <StatusPill state="review" label="Incomplete" />
                    ) : latest?.upstreamStatus === "passed" &&
                      !busy(latest) &&
                      (latest.selectedCaseId ||
                        latest.runIds.length <
                          project.tests.filter((t) => t.disposition === "run").length) &&
                      project.tests.length > 1 ? (
                      <StatusPill state="review" label="Partial run" />
                    ) : (
                      <Verdict execution={latest} />
                    )}
                    <ChevronRight
                      aria-hidden="true"
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <Dialog
        open={Boolean(current)}
        onOpenChange={(value) => {
          if (!value) {
            setSelected(undefined);
            onProjectClose();
          }
        }}
      >
        <DialogContent className="flex max-h-11/12 min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-3xl data-[nested-dialog-open]:opacity-0">
          <div className="flex items-center gap-3 border-b px-5 py-4 pr-12">
            <span className="grid size-10 shrink-0 place-items-center rounded-lg bg-muted text-muted-foreground">
              <FolderCode aria-hidden="true" className="size-5" />
            </span>
            <div className="grid min-w-0 gap-1">
              <DialogTitle className="truncate">{current?.name ?? "e2e project"}</DialogTitle>
              <DialogDescription className="truncate text-xs" title={current?.path}>
                e2e {current?.version} · {current?.configFile}
              </DialogDescription>
            </div>
          </div>
          {current ? (
            <div className="grid min-w-0 gap-4 overflow-y-auto p-5 grid-cols-1">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium tabular-nums">
                  {current.tests.length} {current.tests.length === 1 ? "test case" : "test cases"}
                </h3>
                <div className="flex flex-wrap gap-2">
                  <DesktopSuitePlanner project={current} />
                  <Button variant="ghost" disabled={disabled} onClick={() => refresh.mutate()}>
                    <RefreshCw
                      className={refresh.isPending ? "animate-spin motion-reduce:animate-none" : ""}
                    />
                    Refresh tests
                  </Button>
                  <Button
                    disabled={disabled || !current.tests.some((t) => t.disposition === "run")}
                    onClick={() => run.mutate(undefined)}
                  >
                    <Play />
                    {run.isPending && !run.variables ? "Starting…" : "Run project"}
                  </Button>
                </div>
              </div>
              {error ? <FieldError>{error.message}</FieldError> : null}
              <ProjectRows
                key={current.id}
                label="test cases"
                rows={cases.rows}
                filters={cases.filters}
                initialSearch={
                  current.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())
                    ? ""
                    : search
                }
                searchText={({ test }) => caseSearchText(test)}
              >
                {(items) => (
                  <ul className="overflow-hidden divide-y divide-border rounded-xl border border-border bg-card">
                    {items.map(({ test, state, label, runId, startedAt, outcome }) => (
                      <li
                        key={test.id}
                        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                      >
                        <span className="grid min-w-0 flex-1 basis-56 gap-1.5">
                          <span className="font-medium wrap-anywhere">
                            {test.titlePath.length > 1 ? test.titlePath.join(" › ") : test.title}
                          </span>
                          <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                            <span className="inline-flex min-w-0 items-center gap-1 rounded-md bg-muted px-1.5 py-0.5">
                              <Target aria-hidden="true" className="size-3 shrink-0" />
                              <span className="truncate">{test.target}</span>
                            </span>
                            {test.agent !== "default" ? (
                              <span className="truncate">{test.agent}</span>
                            ) : null}
                            <span className="truncate" title={test.file}>
                              {test.file}
                            </span>
                            {test.disposition === "skip" ? (
                              <span>Skipped</span>
                            ) : test.kind === "setup" ? (
                              <span>Setup · Runs with the project</span>
                            ) : grouped.has(test.id) ? (
                              <span>Serial group · Run the project</span>
                            ) : null}
                          </span>
                        </span>
                        <div className="ml-auto flex items-center gap-1">
                          {runId && current.tests.length > 1 ? (
                            <Link
                              to="/runs/$runId"
                              params={{ runId }}
                              aria-label={`Open latest result for ${test.title} on ${test.target} · ${label}`}
                              title={
                                startedAt === undefined
                                  ? label
                                  : "Latest result · " + new Date(startedAt).toLocaleString()
                              }
                              className="mr-1 inline-flex items-center gap-1 rounded-md py-1 text-muted-foreground hover:text-foreground focus-visible:outline-ring"
                            >
                              <StatusPill state={state} label={label} />
                              <ArrowUpRight aria-hidden="true" className="size-3.5" />
                            </Link>
                          ) : outcome === "incomplete" ? (
                            <StatusPill state="review" label="Incomplete" />
                          ) : outcome === "missing" &&
                            saved.length > 0 &&
                            current.tests.length > 1 ? (
                            <span
                              className="mr-1 text-xs text-muted-foreground"
                              title="No individual result in recent runs"
                            >
                              {label}
                            </span>
                          ) : null}
                          <Button
                            variant="ghost"
                            size="sm"
                            disabled={readSource.isPending}
                            onClick={() => readSource.mutate(test.file)}
                          >
                            <FileCode className="size-4" />
                            Source
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={
                              test.disposition !== "run" ||
                              test.kind === "setup" ||
                              grouped.has(test.id) ||
                              disabled
                            }
                            onClick={() => run.mutate(test.id)}
                          >
                            <Play className="size-4" />
                            Run
                          </Button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </ProjectRows>
              {saved.length > 1 || running ? (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="flex items-center gap-2 font-medium">
                    <History className="size-4 text-muted-foreground" aria-hidden="true" />
                    Run history
                  </h3>
                  {saved.length > 1 && !live ? (
                    <select
                      aria-label="Choose execution"
                      className="max-w-full rounded-md border bg-popover px-2 py-1.5 text-xs tabular-nums"
                      value={executionId}
                      onChange={(event) =>
                        setChoice({ projectId: current.id, id: event.currentTarget.value })
                      }
                    >
                      {saved.map((e) => (
                        <option key={e.id} value={e.id}>
                          {new Date(e.startedAt).toLocaleString()} ·{" "}
                          {e.selectedCaseId
                            ? "One case"
                            : e.runIds.length === 1
                              ? "1 result"
                              : e.runIds.length + " results"}{" "}
                          · {e.upstreamStatus ?? e.status}
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>
              ) : null}
              {running ? (
                <Execution
                  key={running.id}
                  execution={running}
                  onStop={() => stop.mutate()}
                  onRetry={() => retry.mutate()}
                  pending={stop.isPending || retry.isPending}
                />
              ) : null}
            </div>
          ) : null}
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(source)}
        onOpenChange={(value) => {
          if (!value) setSource(undefined);
        }}
      >
        <DialogContent className="max-h-11/12 overflow-y-auto sm:max-w-3xl grid-cols-1">
          <DialogTitle className="break-all pr-8">{source?.file}</DialogTitle>
          <DialogDescription>
            Edit this file in your project, then refresh tests in Relay.
          </DialogDescription>
          <pre className="overflow-x-auto rounded-lg bg-muted p-4 text-xs leading-relaxed">
            <code>{source?.text}</code>
          </pre>
        </DialogContent>
      </Dialog>
    </>
  );
}
function Execution({
  execution,
  onStop,
  onRetry,
  pending,
}: {
  execution: E2EExecution;
  onStop(): void;
  onRetry(): void;
  pending: boolean;
}) {
  const labels = {
    running: "Running with e2e…",
    importing: "Importing evidence…",
    complete:
      execution.availableCaptures || execution.requiredCaptures
        ? "Evidence imported"
        : "Results imported",
    interrupted: "Execution needs attention",
    "import-incomplete": "Evidence incomplete",
  };
  return (
    <section
      className="grid min-w-0 gap-3 rounded-xl border bg-card p-4 grid-cols-1"
      aria-label="e2e execution"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div role="status" className="flex flex-wrap items-center gap-2">
          <Verdict execution={execution} />
          <span className="text-xs text-muted-foreground">{labels[execution.status]}</span>
        </div>
        <span className="text-xs text-muted-foreground tabular-nums">
          {new Date(execution.startedAt).toLocaleString()}
        </span>
        {execution.status === "running" ? (
          <Button variant="outline" size="sm" disabled={pending} onClick={onStop}>
            <Square className="size-4" />
            Stop
          </Button>
        ) : null}
      </div>
      {execution.status === "running" && execution.activeSteps?.length ? (
        <p className="text-sm wrap-anywhere" aria-live="polite">
          {execution.activeSteps.join(" · ")}
        </p>
      ) : null}
      {execution.availableCaptures !== undefined &&
      (execution.availableCaptures > 0 || execution.requiredCaptures !== undefined) ? (
        <p className="text-sm text-muted-foreground">
          {execution.requiredCaptures === undefined
            ? `${execution.availableCaptures} ${execution.availableCaptures === 1 ? "capture" : "captures"} produced`
            : `${execution.availableCaptures} of ${execution.requiredCaptures} required captures available`}{" "}
          {execution.pendingReview ? ` · ${execution.pendingReview} pending review` : ""}
          {execution.accepted ? ` · ${execution.accepted} accepted` : ""}
          {execution.issues
            ? ` · ${execution.issues} ${execution.issues === 1 ? "issue" : "issues"}`
            : ""}
        </p>
      ) : null}
      {execution.error ? (
        <p className="text-sm text-destructive wrap-anywhere">{execution.error}</p>
      ) : null}
      {["import-incomplete", "interrupted"].includes(execution.status) ? (
        <Button variant="outline" disabled={pending} onClick={onRetry}>
          {pending ? "Importing…" : "Retry evidence import"}
        </Button>
      ) : null}
      {execution.runIds.length && execution.results ? (
        <ProjectResults execution={execution} />
      ) : null}
      {execution.logs ? (
        <details className="min-w-0">
          <summary className="cursor-pointer text-sm text-muted-foreground">
            Execution output
          </summary>
          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap rounded-md bg-muted p-3 text-xs leading-relaxed wrap-anywhere">
            {execution.logs}
          </pre>
        </details>
      ) : null}
    </section>
  );
}
