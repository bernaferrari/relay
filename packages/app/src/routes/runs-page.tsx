import { libraryRowSurface, libraryRowContent } from "../components/library-row-styles";
/** @jsxImportSource react */
import { RunThumb } from "../components/run-thumb";
import { RunHistoryDots, runHistoryByRun } from "../components/run-history-dots";
import { StatusPill, runStateOf, type RunState } from "../components/run-status";
import { formatDuration } from "../components/run-report-formatters";
import { isActiveRunPhase, type ProductRunSummary } from "@relay/product/catalog";
import { Tabs, TabsList, TabsTrigger } from "@relay/ui-react/components/tabs";
import { Button } from "@relay/ui-react/components/button";

import { useQuery } from "@tanstack/react-query";
import {
  Link,
  getRouteApi,
  useNavigate,
  useRouteContext,
  useLocation,
} from "@tanstack/react-router";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { RunCoverage, RunInvestigations } from "./run-insights";
import { buildsForRuns, buildKey } from "../data/run-insights";
import { SelectField } from "../components/filter-select";
import { LibrarySearch, LibraryToolbar } from "../components/library-toolbar";
import { EmptyState } from "../components/product-patterns";
import { RunHistoryList, type RunHistoryRowInteraction } from "../components/run-history-list";
import { LibraryPage, PageHeader } from "../components/page-layout";
import { catalogQueryKeys } from "../data/catalog-queries";
import { PageLoading, RecordingProblem, RefreshProblem } from "./recording-shared";
import { useCollectionReturnFocus } from "../hooks/use-collection-return-focus";
import { Camera, ChevronRight, Globe, ScanEye, X } from "lucide-react";
import { formatReviewCount, useReviewCount } from "../layout/review-count";
import {
  collapsePlanResultRows,
  screenshotReviewLabel,
  hasScreenshotReviewAttention,
} from "./runs-plan-results";
import { capitalizedRelativeTime } from "#lib/relative-time";
import { productLinkClassName } from "../lib/class-names";

const routeApi = getRouteApi("/runs");

type RunView = "all" | "failed" | "needs-review" | "investigations" | "coverage";

const runViews: readonly { id: RunView; label: string }[] = [
  { id: "all", label: "All" },
  { id: "failed", label: "Failed" },
  { id: "needs-review", label: "Needs review" },
  { id: "investigations", label: "Investigations" },
  { id: "coverage", label: "Coverage" },
];

export function RunsPage() {
  const { catalogService } = useRouteContext({ from: "__root__" });
  const search = routeApi.useSearch() as {
    app?: unknown;
    test?: unknown;
    view?: unknown;
    build?: unknown;
    history?: unknown;
    q?: unknown;
  };
  const navigate = useNavigate({ from: "/runs" });
  const [query, setQuery] = useState(() => (typeof search.q === "string" ? search.q : ""));
  const deferredQuery = useDeferredValue(query.trim().toLocaleLowerCase());
  const view = runView(search.view);
  const app = typeof search.app === "string" ? search.app : "";
  const testId = typeof search.test === "string" ? search.test : "";
  const insights = view === "coverage" || view === "investigations";
  const build = insights && typeof search.build === "string" ? search.build : "";
  const reviewCount = useReviewCount(app || undefined);
  useEffect(() => {
    setQuery(typeof search.q === "string" ? search.q : "");
  }, [search.q]);
  const historyComplete = typeof catalogService.listRunsComplete === "function";
  const runs = useQuery({
    queryKey: [...catalogQueryKeys.runs, historyComplete ? "complete" : "first-page", app, testId],
    queryFn: () =>
      historyComplete
        ? catalogService.listRunsComplete!({
            appMapId: app || undefined,
            testId: testId || undefined,
          })
        : catalogService.listRuns({ appMapId: app || undefined, testId: testId || undefined }),
    staleTime: 10_000,
    refetchInterval: (queryState) =>
      queryState.state.data?.some((run) => isActiveRunPhase(run.phase)) ? 3_000 : false,
  });
  const scopedRuns = useMemo(
    () =>
      insights
        ? (runs.data ?? []).filter(
            (run) => (!app || run.appMapId === app) && (!testId || run.testId === testId),
          )
        : [],
    [runs.data, app, testId, insights],
  );
  const builds = useMemo(() => buildsForRuns(scopedRuns), [scopedRuns]);
  const visibleRuns = useMemo(() => {
    if (insights) return [];
    const searched = (runs.data ?? []).filter(
      (run) =>
        (!app || run.appMapId === app) &&
        (!testId || run.testId === testId) &&
        (!deferredQuery ||
          `${run.title} ${run.testName ?? ""} ${run.appName ?? ""} ${run.targetName ?? ""} ${platformName(run.platform) ?? ""} ${run.failureSummary ?? ""}`
            .toLocaleLowerCase()
            .includes(deferredQuery)),
    );
    // Filters select Results, but never discard the sibling Runs needed to
    // describe a Plan accurately (including other devices and pending reviews).
    const matching = searched.filter((run) => {
      if (view === "failed") {
        const state = runStateOf(run);
        return state === "failed" || state === "blocked";
      }
      if (view === "needs-review")
        return (
          hasScreenshotReviewAttention(run) ||
          run.review?.status === "pending" ||
          run.outcome === "uncertain"
        );
      return true;
    });
    const selected = new Set(
      matching.map((run) => (run.batchId ? `plan:${run.batchId}` : `run:${run.id}`)),
    );
    const rows = new Map(
      collapsePlanResultRows(runs.data ?? []).map((run) => [
        run.batchId ? `plan:${run.batchId}` : `run:${run.id}`,
        run,
      ]),
    );
    return [...selected].flatMap((key) => {
      const row = rows.get(key);
      return row ? [row] : [];
    });
  }, [app, deferredQuery, runs.data, testId, view, insights]);
  const history = useMemo(() => runHistoryByRun(runs.data ?? [], runStateOf, runTime), [runs.data]);
  const returnFocus = useCollectionReturnFocus("relay:focus:/runs", visibleRuns, [
    "/runs/",
    "/batches/",
  ]);
  function setView(next: RunView) {
    void navigate({
      search: (previous) => ({
        ...previous,
        build: next === "investigations" || next === "coverage" ? build || undefined : undefined,
        history: undefined,
        view: next === "all" ? undefined : next,
      }),
    });
  }

  function updateQuery(next: string) {
    setQuery(next);
    void navigate({
      search: (previous) => ({ ...previous, q: next || undefined }),
      replace: true,
    });
  }

  const scope = runs.data?.find(
    (run) => (!testId || run.testId === testId) && (!app || run.appMapId === app),
  );
  const filters = [
    ...(app ? [{ key: "app", label: scope?.appName || "Selected app" }] : []),
    ...(testId ? [{ key: "test", label: scope?.testName || "Selected test" }] : []),
  ];

  function clearFilters() {
    setQuery("");
    void navigate({
      search: (previous) => ({
        ...previous,
        app: undefined,
        test: undefined,
        view: undefined,
        build: undefined,
        history: undefined,
        q: undefined,
      }),
    });
  }

  return (
    <LibraryPage className="flex min-h-full flex-col" onClickCapture={returnFocus.onClickCapture}>
      <PageHeader
        title="Runs"
        description={
          view === "investigations"
            ? "Compare failed and blocked runs with passing runs from the same test and setup."
            : view === "coverage"
              ? "See which tests passed and where a result is still missing."
              : filters.length || view !== "all" || query.trim()
                ? "Showing filtered runs, newest first."
                : "Everything that ran, newest first."
        }
        actions={
          reviewCount ? (
            <Button
              nativeButton={false}
              size="sm"
              variant="outline"
              render={<Link to="/review" search={app ? { app } : {}} />}
            >
              <ScanEye aria-hidden="true" />
              {testId
                ? app
                  ? "Review app screenshots"
                  : "Review all screenshots"
                : "Review screenshots"}
              <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">
                {formatReviewCount(reviewCount)}
              </span>
            </Button>
          ) : null
        }
      />

      <LibraryToolbar
        label="Filter runs"
        tabs={
          <Tabs
            className="min-w-0 max-w-full"
            value={view}
            onValueChange={(next) => setView(next as RunView)}
          >
            <TabsList
              variant="line"
              className="max-w-full flex-wrap justify-start gap-x-2 gap-y-2 group-data-horizontal/tabs:h-auto"
              aria-label="Run view"
            >
              {runViews.map((item) => (
                <TabsTrigger
                  key={item.id}
                  value={item.id}
                  className="min-h-10 flex-none px-2 transition-colors"
                >
                  {item.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
        }
        search={
          <LibrarySearch
            id="run-search"
            label="Search runs"
            value={query}
            placeholder="Search by test, app, or device"
            onChange={updateQuery}
          />
        }
        filters={
          <>
            {insights && (builds.length > 0 || build) ? (
              <SelectField
                label="Build or commit"
                value={build || "all"}
                className="w-full min-w-0 sm:w-56 [&_label]:sr-only"
                options={[
                  { value: "all", label: "All builds" },
                  ...builds,
                  ...(build && !builds.some((option) => option.value === build)
                    ? [{ value: build, label: "Unavailable build" }]
                    : []),
                ]}
                onValueChange={(value) =>
                  void navigate({
                    search: (previous) => ({
                      ...previous,
                      build: value === "all" ? undefined : value,
                    }),
                  })
                }
              />
            ) : null}
            {filters.map(({ key, label }) => (
              <Button
                key={key}
                variant="secondary"
                size="sm"
                className="max-w-full sm:max-w-56"
                aria-label={`Remove ${key} filter for ${label}`}
                onClick={() =>
                  void navigate({ search: (previous) => ({ ...previous, [key]: undefined }) })
                }
              >
                <span className="truncate">{label}</span>
                <X aria-hidden="true" />
              </Button>
            ))}
            {query ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  updateQuery("");
                  document.getElementById("run-search")?.focus();
                }}
              >
                Clear search
              </Button>
            ) : null}
          </>
        }
      />

      {runs.isPending ? <PageLoading label="Loading runs…" /> : null}
      <RecordingProblem
        error={runs.data === undefined ? runs.error : null}
        onRetry={() => void runs.refetch()}
        retrying={runs.isFetching}
        layout="centered"
      />

      {runs.isError && runs.data !== undefined ? (
        <RefreshProblem
          subject="runs"
          onRetry={() => void runs.refetch()}
          retrying={runs.isFetching}
        />
      ) : null}

      {runs.data && view === "coverage" ? (
        <RunCoverage
          runs={scopedRuns}
          query={deferredQuery}
          app={app}
          testId={testId}
          build={build}
        />
      ) : null}
      {runs.data && view === "investigations" ? (
        <RunInvestigations
          includeHistory={search.history === "all"}
          onHistoryChange={(show) =>
            void navigate({
              search: (previous) => ({ ...previous, history: show ? "all" : undefined }),
            })
          }
          runs={build ? scopedRuns.filter((run) => buildKey(run) === build) : scopedRuns}
          query={deferredQuery}
        />
      ) : null}
      {runs.data !== undefined && visibleRuns.length ? (
        <div className="mt-3 grid gap-6" aria-live="polite">
          {runsByDay(visibleRuns).map(({ label, runs: dayRuns, live }) => (
            <section key={label} aria-label={label} className="grid gap-2">
              <h2
                className={`flex items-center gap-2 px-0.5 text-sm font-semibold ${live ? "text-brand" : ""}`}
              >
                {live ? (
                  <span
                    className="size-2 animate-pulse rounded-full bg-brand motion-reduce:animate-none"
                    aria-hidden="true"
                  />
                ) : null}
                {label}
                <span className="font-normal text-muted-foreground">{dayRuns.length}</span>
              </h2>
              <RunHistoryList runs={dayRuns}>
                {(run, _index, interaction) => (
                  <RunRow run={run} interaction={interaction} history={history.get(run.id)} />
                )}
              </RunHistoryList>
            </section>
          ))}
          <p className="px-0.5 text-xs text-muted-foreground">
            {runs.isError
              ? "Last loaded runs"
              : runViewDescription(view, historyComplete && !filters.length && !deferredQuery)}
          </p>
        </div>
      ) : null}

      {runs.data !== undefined && !insights && !visibleRuns.length ? (
        deferredQuery || filters.length || view !== "all" ? (
          <EmptyState
            title={
              deferredQuery
                ? "No runs match your search"
                : filters.length
                  ? "No runs match these filters"
                  : emptyRunTitle(view)
            }
            detail={
              deferredQuery
                ? "Try another test, app, or device name."
                : "Show all runs to see the rest of your history."
            }
            action={
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                Show all runs
              </Button>
            }
          />
        ) : (
          <div className="flex flex-1 items-center justify-center">
            <EmptyState
              title="No runs yet"
              detail="Open a saved test and run it in a browser or on a device."
              action={
                <Link className={productLinkClassName} to="/tests">
                  Browse saved tests
                </Link>
              }
            />
          </div>
        )
      ) : null}
    </LibraryPage>
  );
}

function RunRow({
  run,
  interaction,
  history,
}: {
  run: ProductRunSummary;
  interaction?: RunHistoryRowInteraction;
  history?: readonly RunState[];
}) {
  const location = useLocation();
  const plan = Boolean(run.batchId);
  const title = plan ? run.title : (run.testName ?? run.title);
  const device = run.targetName ?? platformName(run.platform);
  const failure = plan ? undefined : run.failureSummary;
  const screenshotReview = failure ? undefined : screenshotReviewLabel(run.captureSummary);
  const genericBrowser = device === "Browser";
  const chromeBrowser = run.platform === "browser" && /\bchrome\b/i.test(run.targetName ?? "");
  const className = `${libraryRowSurface} ${libraryRowContent} ${failure ? "" : "h-16"} grid-cols-[auto_minmax(0,1fr)_auto] gap-3.5 sm:gap-5`;
  const state = runStateOf(run);
  const body = (
    <>
      <RunThumb runId={run.id} label={title} available={run.frameCount !== 0} />
      <span className="grid min-w-0 gap-1.5">
        <strong className="truncate text-sm font-semibold text-foreground">{title}</strong>
        <span className="flex min-w-0 items-center gap-2 overflow-hidden whitespace-nowrap text-xs text-muted-foreground">
          <StatusPill state={state} />
          {run.flaky && state === "passed" ? (
            <span className="text-warning-foreground">Flaky</span>
          ) : null}
          {genericBrowser || chromeBrowser ? (
            <span className="inline-flex shrink-0 items-center" title={device}>
              {chromeBrowser ? (
                <svg
                  viewBox="0 0 24 24"
                  className="size-4"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="12" r="10" />
                  <circle cx="12" cy="12" r="4" />
                  <path d="M12 8h9.2M15.5 14l-4.6 7.9M8.5 14 3.9 6.1" />
                </svg>
              ) : (
                <Globe className="size-4" aria-hidden="true" />
              )}
              <span className="sr-only">{device}</span>
            </span>
          ) : (
            <span className="truncate">{device || (plan ? "Plan Result" : "Saved run")}</span>
          )}
          <span aria-hidden="true">·</span>
          <span className="shrink-0 tabular-nums">
            {plan && run.caseCount
              ? `${run.caseCount} tests`
              : run.durationMs === undefined
                ? phaseDetail(run)
                : formatDuration(run.durationMs)}
          </span>
        </span>
        {failure ? (
          <span className="line-clamp-2 text-sm text-foreground wrap-anywhere" title={failure}>
            {failure}
          </span>
        ) : null}
      </span>
      <span className="flex min-w-0 items-center gap-3">
        <span className="grid justify-items-end gap-2">
          <span className="flex items-center gap-2.5">
            {history ? <RunHistoryDots states={history} /> : null}
            <time
              className="text-xs text-muted-foreground tabular-nums"
              dateTime={new Date(runTime(run)).toISOString()}
              title={new Date(runTime(run)).toLocaleString()}
            >
              {relativeTime(runTime(run))}
            </time>
          </span>
          {screenshotReview ? (
            <span
              className="flex max-w-48 items-center gap-1.5 text-xs text-muted-foreground"
              title={screenshotReview}
              aria-label={`Screenshots: ${screenshotReview}`}
            >
              <Camera className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="truncate">{screenshotReview}</span>
            </span>
          ) : null}
        </span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground/60" aria-hidden="true" />
      </span>
    </>
  );
  if (run.batchId) {
    return (
      <Link
        to="/batches/$batchId"
        params={{ batchId: run.batchId }}
        search={{ returnTo: location.href }}
        className={className}
        {...interaction}
      >
        {body}
      </Link>
    );
  }
  return (
    <Link
      to="/runs/$runId"
      params={{ runId: run.id }}
      search={{ returnTo: location.href }}
      className={className}
      {...interaction}
    >
      {body}
    </Link>
  );
}

/** Running work first, then one group per day, newest first. */
function runsByDay(runs: readonly ProductRunSummary[]) {
  const live = runs.filter((run) => isActiveRunPhase(run.phase));
  const done = runs
    .filter((run) => !isActiveRunPhase(run.phase))
    .sort((left, right) => runTime(right) - runTime(left));
  const groups: { label: string; runs: ProductRunSummary[]; live?: boolean }[] = [];
  if (live.length)
    groups.push({
      label: live.some((run) => run.phase === "paused") ? "Active runs" : "Running now",
      runs: live,
      live: true,
    });
  for (const run of done) {
    const label = dayLabel(runTime(run));
    const group = groups.at(-1);
    if (group && !group.live && group.label === label) group.runs.push(run);
    else groups.push({ label, runs: [run] });
  }
  return groups;
}

function dayLabel(value: number): string {
  const day = new Date(value);
  const today = new Date();
  const start = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const days = Math.round((start(today) - start(day)) / 86_400_000);
  if (days === 0) return "Today";
  if (days === 1) return "Yesterday";
  return day.toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    ...(day.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  });
}

function runView(value: unknown): RunView {
  return runViews.find((item) => item.id === value)?.id ?? "all";
}

function runViewDescription(view: RunView, historyComplete: boolean) {
  if (view === "failed") return "Failures and runs that could not start";
  if (view === "needs-review") return "Runs with results or screenshots to review";
  return historyComplete ? "End of run history" : "End of results";
}

function emptyRunTitle(view: RunView) {
  if (view === "failed") return "Nothing failed";
  if (view === "needs-review") return "Nothing to review";
  return "No runs match";
}

function phaseDetail(run: ProductRunSummary) {
  if (run.phase === "queued") return "Waiting to start";
  if (run.phase === "paused") return "Open to resume";
  if (run.phase === "running") return "In progress";
  if (run.phase === "failed") return "Could not complete";
  if (run.phase === "cancelled") return "Cancelled";
  if (run.outcome === "uncertain") return "Needs review";
  return "Report available";
}

function platformName(value: string | undefined) {
  if (value === "ios") return "Apple device";
  if (value === "android") return "Android device";
  if (value === "browser") return "Browser";
  return undefined;
}

function relativeTime(value: number): string {
  const now = Date.now();
  if (now - value < 86_400_000) return capitalizedRelativeTime(value, now);
  // Rows sit under a day heading, so older rows only need the time of day.
  return new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" }).format(value);
}

function runTime(run: ProductRunSummary): number {
  return run.finishedAt ?? run.startedAt ?? run.queuedAt;
}
