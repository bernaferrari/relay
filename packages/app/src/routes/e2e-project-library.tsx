import { useProjectLibrary, caseSearchText, matchingCount } from "./use-project-library";
/** @jsxImportSource react */
import { useState } from "react";
import { Link } from "@tanstack/react-router";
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
  FileCode,
  FolderCode,
  Network,
  Play,
  RefreshCw,
  ListChecks,
  History,
  ArrowUpRight,
} from "lucide-react";
import { StatusPill } from "../components/run-status";
import { ProjectRows, Execution, Verdict } from "./e2e-project-list";
import { DesktopSuitePlanner } from "./desktop-suite-planner";
import { ProjectOverview } from "./e2e-project-overview";
import { currentE2ERunnerVersion } from "@relay/protocol";
import { ProjectLaunch } from "../flow-map/project-launch";
import { ProjectMap } from "../flow-map/open-project-map";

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
  const [mapOpen, setMapOpen] = useState<false | true | string>(false);
  const library = useProjectLibrary({
    search,
    onCount,
    onMatchCount,
    initialProjectId,
    onOpenChange,
  });
  const { current } = library;
  return (
    <>
      <Dialog
        open={open}
        onOpenChange={(value) => {
          if (!library.add.isPending) onOpenChange(value);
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
              if (library.path.trim() && !library.add.isPending) library.add.mutate();
            }}
          >
            <Field>
              <FieldLabel htmlFor="e2e-project-folder">Project folder</FieldLabel>
              <Input
                id="e2e-project-folder"
                value={library.path}
                onChange={(event) => library.setPath(event.currentTarget.value)}
                placeholder="/absolute/path/to/project"
                disabled={library.add.isPending}
                autoComplete="off"
                spellCheck={false}
              />
            </Field>
            {library.add.error ? <FieldError>{library.add.error.message}</FieldError> : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="ghost"
                disabled={library.add.isPending}
                onClick={() => onOpenChange(false)}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={!library.path.trim() || library.add.isPending}>
                {library.add.isPending ? "Discovering tests…" : "Trust project and open"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
      {visible && library.projects.error ? (
        <div role="alert" className="mt-4 flex items-center justify-between gap-2 text-sm">
          <span>Couldn’t load code projects.</span>
          <Button variant="outline" size="sm" onClick={() => void library.projects.refetch()}>
            Try again
          </Button>
        </div>
      ) : null}
      {visible && library.matches.length ? (
        <section className="mt-4" aria-label="e2e projects">
          <h2 className="mb-2 text-sm font-medium text-muted-foreground">Code projects</h2>
          <ul className="overflow-hidden divide-y divide-border rounded-xl border border-border bg-card">
            {library.matches.map((project) => {
              const testCount = matchingCount(project, "");
              const found = matchingCount(project, search.toLocaleLowerCase());
              const history = library.timeline.get(project.id) ?? [];
              const preview =
                library.matches.length === 1
                  ? found === testCount
                    ? project.tests
                    : project.tests.filter((t) =>
                        caseSearchText(t).toLocaleLowerCase().includes(search.toLocaleLowerCase()),
                      )
                  : undefined;
              return (
                <ProjectOverview
                  key={project.id}
                  project={project}
                  history={history}
                  testCount={testCount}
                  found={found}
                  preview={preview}
                  verdict={<Verdict execution={history[0]} />}
                  open={(destination, caseId) => {
                    library.setSelected(project.id);
                    library.setPanel(destination === "history" ? "history" : undefined);
                    setMapOpen(destination === "map" ? (caseId ?? true) : false);
                    library.setChoice(undefined);
                    library.run.reset();
                    library.refresh.reset();
                    library.readSource.reset();
                    library.stop.reset();
                    library.retry.reset();
                  }}
                />
              );
            })}
          </ul>
        </section>
      ) : null}
      <Dialog
        open={Boolean(current)}
        onOpenChange={(value) => {
          if (!value) {
            if (mapOpen) {
              setMapOpen(false);
              return;
            }
            library.setSelected(undefined);
            onProjectClose();
          }
        }}
      >
        <DialogContent
          showCloseButton={!mapOpen}
          className={
            mapOpen
              ? "flex h-[calc(100dvh-24px)] max-w-[calc(100vw-24px)] min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-[calc(100vw-24px)]"
              : "flex max-h-11/12 min-w-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-4xl sm:w-11/12 data-[nested-dialog-open]:opacity-0 [&>[data-slot=dialog-close]]:top-4 [&>[data-slot=dialog-close]]:right-3"
          }
        >
          {mapOpen && current ? (
            <ProjectMap
              project={current}
              reviewCase={typeof mapOpen === "string" ? mapOpen : undefined}
              active={library.running}
              saved={library.saved}
              choose={(id) => library.setChoice({ projectId: current.id, id })}
              close={() => setMapOpen(false)}
              run={library.run.mutate}
              stop={() => library.stop.mutate()}
              stopping={library.stop.isPending}
              source={(file) => library.readSource.mutate(file)}
              grouped={library.grouped}
              disabled={library.disabled}
              loading={library.active.isPending && Boolean(library.executionId)}
              error={library.error?.message}
            />
          ) : (
            <>
              <header className="flex shrink-0 flex-col gap-3 px-4 pt-4 sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:pt-3.5 sm:pr-14">
                <div className="flex min-w-0 items-center gap-3 max-sm:pr-8">
                  <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                    <FolderCode aria-hidden="true" className="size-5" />
                  </span>
                  <div className="grid min-w-0 gap-0.5">
                    <DialogTitle className="truncate text-base font-semibold" title={current?.name}>
                      {current?.name ?? "e2e project"}
                    </DialogTitle>
                    <DialogDescription className="truncate text-xs" title={current?.path}>
                      e2e {current?.version} · {current?.configFile}
                    </DialogDescription>
                  </div>
                </div>
                {current && (
                  <div className="flex shrink-0 flex-wrap items-center justify-between gap-2">
                    <Button variant="outline" onClick={() => setMapOpen(true)}>
                      <Network className="max-[360px]:hidden" aria-hidden="true" /> Test map
                    </Button>
                    <ProjectLaunch
                      project={current}
                      grouped={library.grouped}
                      disabled={library.disabled}
                      starting={library.run.isPending && !library.run.variables?.testId}
                      launch={library.run.mutate}
                    />
                  </div>
                )}
              </header>
              {current ? (
                <>
                  <div className="mt-3 flex shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1 border-b px-4 sm:px-5">
                    <div role="group" aria-label="Project view" className="flex items-center gap-4">
                      <button
                        type="button"
                        aria-pressed={!library.showHistory}
                        onClick={() => library.setPanel("tests")}
                        className="inline-flex h-11 items-center gap-1.5 border-b-2 border-transparent text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-ring aria-pressed:border-primary aria-pressed:text-foreground"
                      >
                        <ListChecks aria-hidden="true" className="hidden size-4 sm:block" />
                        Test cases{" "}
                        <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums">
                          {current.tests.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        aria-pressed={library.showHistory}
                        onClick={() => library.setPanel("history")}
                        className="inline-flex h-11 items-center gap-1.5 border-b-2 border-transparent text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-ring aria-pressed:border-primary aria-pressed:text-foreground"
                      >
                        <History aria-hidden="true" className="hidden size-4 sm:block" />
                        Run history{" "}
                        <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs tabular-nums">
                          {library.historyCount}
                        </span>
                        {library.live && (
                          <span className="size-2 rounded-full bg-primary" title="In progress" />
                        )}
                      </button>
                    </div>
                    <div className="flex items-center gap-1 max-sm:order-first max-sm:w-full max-sm:justify-between [&>button]:text-xs [&>button]:text-muted-foreground">
                      <DesktopSuitePlanner project={current} />
                      <Button
                        variant="ghost"
                        disabled={library.disabled}
                        onClick={() => library.refresh.mutate()}
                      >
                        <RefreshCw
                          className={
                            library.refresh.isPending
                              ? "animate-spin motion-reduce:animate-none"
                              : ""
                          }
                        />
                        Refresh tests
                      </Button>
                    </div>
                  </div>
                  {library.error ? (
                    <FieldError className="max-h-20 overflow-auto px-4 pt-3 wrap-anywhere">
                      {library.error.message}
                    </FieldError>
                  ) : null}
                  <div className="min-h-0 overflow-y-auto overscroll-contain">
                    <div hidden={library.showHistory} className="px-3 py-2 sm:px-5 sm:py-3">
                      {current.tests.length === 0 && (
                        <p className="py-8 text-center text-sm text-muted-foreground">
                          No test cases found. Add a test to this project, then refresh tests.
                        </p>
                      )}
                      <ProjectRows
                        key={current.id}
                        label="test cases"
                        rows={library.cases.rows}
                        filters={library.cases.filters}
                        initialSearch={
                          current.name.toLocaleLowerCase().includes(search.toLocaleLowerCase())
                            ? ""
                            : search
                        }
                        searchText={({ test }) => caseSearchText(test)}
                      >
                        {(items) => (
                          <ul className="divide-y divide-border/80">
                            {items.map(({ test, state, label, runId, startedAt, outcome }) => (
                              <li
                                key={test.id}
                                className="flex min-w-0 flex-col gap-1.5 px-1 py-2.5 sm:flex-row sm:items-center sm:gap-4 sm:py-3"
                              >
                                <span className="grid min-w-0 gap-1 sm:flex-1">
                                  <span className="text-sm font-medium leading-5 wrap-anywhere">
                                    {test.titlePath.length > 1
                                      ? test.titlePath.join(" › ")
                                      : test.title}
                                  </span>
                                  <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                                    <span className="inline-flex min-w-0 items-center gap-1.5">
                                      <span className="truncate">{test.target}</span>
                                      <span aria-hidden="true">·</span>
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
                                    ) : library.grouped.has(test.id) ? (
                                      <span>Serial group · Run the project</span>
                                    ) : null}
                                  </span>
                                </span>
                                <div className="flex min-w-0 flex-wrap items-center gap-1 sm:ml-auto sm:flex-nowrap">
                                  {runId && current.tests.length > 1 ? (
                                    <Link
                                      to="/runs/$runId"
                                      params={{ runId }}
                                      aria-label={`Open latest result for ${test.title} on ${test.target} · ${label}`}
                                      title={
                                        startedAt === undefined
                                          ? label
                                          : "Latest result · " +
                                            new Date(startedAt).toLocaleString()
                                      }
                                      className="group inline-flex min-h-8 items-center gap-1 rounded-md text-muted-foreground hover:text-foreground focus-visible:outline-ring sm:w-32"
                                    >
                                      <StatusPill state={state} label={label} />
                                      <ArrowUpRight
                                        aria-hidden="true"
                                        className="size-3.5 opacity-60 group-hover:opacity-100"
                                      />
                                    </Link>
                                  ) : outcome === "incomplete" ? (
                                    <StatusPill state="review" label="Incomplete" />
                                  ) : outcome === "missing" &&
                                    library.saved.length > 0 &&
                                    current.tests.length > 1 ? (
                                    <span
                                      className="mr-1 text-xs text-muted-foreground"
                                      title="No individual result in recent runs"
                                    >
                                      {label}
                                    </span>
                                  ) : null}
                                  <span className="ml-auto flex items-center gap-1 text-muted-foreground">
                                    {runId && (
                                      <Button
                                        variant="ghost"
                                        size="icon"
                                        aria-label={"Run history for " + test.title}
                                        title="Run history"
                                        onClick={() => setMapOpen(test.id)}
                                      >
                                        <History className="size-4" />
                                        <span className="sr-only">History</span>
                                      </Button>
                                    )}
                                    <Button
                                      variant="ghost"
                                      size="icon"
                                      aria-label={"View source for " + test.title}
                                      title="View source"
                                      disabled={library.readSource.isPending}
                                      onClick={() => library.readSource.mutate(test.file)}
                                    >
                                      <FileCode className="size-4" />
                                      <span className="sr-only">Source</span>
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      aria-label={"Run " + test.title + " on " + test.target}
                                      className="ml-1 h-8"
                                      disabled={
                                        test.disposition !== "run" ||
                                        test.kind === "setup" ||
                                        library.grouped.has(test.id) ||
                                        library.disabled
                                      }
                                      onClick={() => library.run.mutate({ testId: test.id })}
                                    >
                                      <Play className="size-4" />
                                      Run
                                    </Button>
                                  </span>
                                </div>
                              </li>
                            ))}
                          </ul>
                        )}
                      </ProjectRows>
                    </div>
                    <div hidden={!library.showHistory} className="p-3 sm:p-5">
                      {library.saved.length > 1 && !library.live && (
                        <div className="mb-3 flex min-w-0 flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-medium text-muted-foreground">
                            {library.executionId === library.saved[0]?.id
                              ? "Latest run"
                              : "Earlier run"}
                          </span>
                          <select
                            aria-label="Choose execution"
                            className="h-9 min-w-0 max-w-full rounded-lg border bg-popover px-2 text-xs tabular-nums focus-visible:outline-ring max-sm:w-full"
                            value={library.executionId}
                            onChange={(event) =>
                              library.setChoice({
                                projectId: current.id,
                                id: event.currentTarget.value,
                              })
                            }
                          >
                            {library.saved.map((e, index) => (
                              <option key={e.id} value={e.id}>
                                {index === 0 ? "Latest · " : ""}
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
                        </div>
                      )}
                      {library.running ? (
                        <Execution
                          key={library.running.id}
                          execution={library.running}
                          onStop={() => library.stop.mutate()}
                          onRetry={() => library.retry.mutate()}
                          pending={library.stop.isPending || library.retry.isPending}
                        />
                      ) : (
                        <div className="grid justify-items-center gap-1 py-9 text-center">
                          <History
                            className="mb-1 size-5 text-muted-foreground"
                            aria-hidden="true"
                          />
                          <h3 className="font-medium">
                            {library.executionId ? "Loading run…" : "No runs yet"}
                          </h3>
                          {!library.executionId && (
                            <p className="text-sm text-muted-foreground">
                              Run the project or an individual case to see results here.
                            </p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </>
              ) : null}
            </>
          )}
        </DialogContent>
      </Dialog>
      <Dialog
        open={Boolean(library.source)}
        onOpenChange={(value) => {
          if (!value) library.setSource(undefined);
        }}
      >
        <DialogContent className="max-h-11/12 overflow-y-auto sm:max-w-3xl grid-cols-1">
          <DialogTitle className="break-all pr-8">{library.source?.file}</DialogTitle>
          <DialogDescription>
            Edit this file in your project, then refresh tests in Relay.
          </DialogDescription>
          <pre className="overflow-x-auto rounded-lg bg-muted p-4 text-xs leading-relaxed">
            <code>{library.source?.text}</code>
          </pre>
        </DialogContent>
      </Dialog>
    </>
  );
}
