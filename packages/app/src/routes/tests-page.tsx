/** @jsxImportSource react */
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import { useQueries, useQuery } from "@tanstack/react-query";
import { Link, getRouteApi, useNavigate, useRouteContext } from "@tanstack/react-router";
import { isActiveRunPhase, type ProductTestSummary } from "@relay/product/catalog";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@relay/ui-react/components/tabs";
import { TestLibraryList as TestList } from "./test-library-list";
import { RecordingDraftList } from "./recording-draft-list";
import {
  isTestDraft,
  runTime,
  relativeTime,
  matchesResult,
  resultFilter,
  type ResultFilter,
} from "./test-library-presentation";
import { Button } from "@relay/ui-react/components/button";
import { ChevronRight, CircleDot, CircleX, Clock, Eye, Play, Plus, X } from "lucide-react";
import { LibrarySearch } from "../components/library-toolbar";
import { useLibraryHistory } from "./use-library-history";
import { FirstTest } from "./first-test";
import { EmptyState } from "../components/product-patterns";
import { LibraryPage, PageHeader } from "../components/page-layout";
import { runStateOf, type RunState } from "../components/run-status";
import { libraryRowSurface } from "../components/library-row-styles";
import { catalogQueryKeys } from "../data/catalog-queries";
import { createReviewProductService, reviewQueryKeys } from "../data/review-product-service";
import { recordingQueryKeys } from "../data/recording-queries";
import { runQueryKeys } from "../data/run-queries";
import { readRunPointer } from "../data/run-pointer";
import { readWorkflowPointer } from "../data/workflow-pointer";
import type { ProductPlanSchedule, ProductSuite } from "../data/suite-profile-product-service";
import { PageLoading, RecordingProblem } from "./recording-shared";
import { PlanResultSummary } from "./plan-result-summary";
import { E2EProjectLibrary } from "./e2e-project-library";
import { NewPlanDialog } from "./new-plan-dialog";
import { PlanLibraryQueryState } from "./plan-library-query-state";
import { useCollectionReturnFocus } from "../hooks/use-collection-return-focus";

const routeApi = getRouteApi("/tests");

type LibraryView = "tests" | "plans" | "drafts";

/**
 * Saved Tests are visible first, including Tests that belong to a plan.
 * Plans and unfinished drafts have their own URL-backed views.
 */
export function TestsPage() {
  const { catalogService, platform, productService, suiteProfileService } = useRouteContext({
    from: "__root__",
  });
  const search = routeApi.useSearch() as {
    app?: unknown;
    result?: unknown;
    q?: unknown;
    view?: unknown;
    plan?: unknown;
    e2eProject?: unknown;
  };
  const navigate = useNavigate({ from: "/tests" });
  const [e2eOpen, setE2EOpen] = useState(false);
  const [codeMatches, setCodeMatches] = useState(0);
  const [codeTestCount, setCodeTestCount] = useState(0);
  const [query, setQuery] = useState(() => (typeof search.q === "string" ? search.q : ""));
  const deferredQuery = useDeferredValue(query.trim().toLocaleLowerCase());
  const result = resultFilter(search.result);
  const view: LibraryView =
    search.view === "drafts"
      ? "drafts"
      : search.view === "plans" || search.plan
        ? "plans"
        : "tests";
  const app = typeof search.app === "string" ? search.app : "";
  useEffect(() => {
    setQuery(typeof search.q === "string" ? search.q : "");
  }, [search.q]);

  const tests = useQuery({
    queryKey: catalogQueryKeys.tests,
    queryFn: () => catalogService.listTests(),
    staleTime: 0,
    refetchInterval: ({ state }) =>
      state.data?.some((test) => test.recentRun && isActiveRunPhase(test.recentRun.phase))
        ? 3000
        : false,
  });
  const suites = useQuery({
    queryKey: ["suites", "all"],
    queryFn: () => suiteProfileService.listSuites(undefined),
    staleTime: 15_000,
    retry: false,
  });
  const recordings = useQuery({
    queryKey: recordingQueryKeys.drafts,
    queryFn: () => productService.listDrafts?.() ?? [],
    staleTime: 0,
    retry: false,
  });
  const schedules = useQueries({
    queries: (suites.data ?? []).map((suite) => ({
      queryKey: ["suites", suite.appMapId, suite.id, "schedules"],
      queryFn: () => suiteProfileService.listPlanSchedules?.({ combineId: suite.id }) ?? [],
      staleTime: 60_000,
      enabled: typeof suiteProfileService.listPlanSchedules === "function",
    })),
  });
  const review = useMemo(() => createReviewProductService(platform), [platform]);
  const inbox = useQuery({
    queryKey: reviewQueryKeys.inbox(),
    queryFn: () => review.inbox(),
    staleTime: 30_000,
  });
  const inProgress = useInProgress(app);

  const { all, shared, byKey } = useLibraryHistory(catalogService, app, tests.data);
  const inApp = (test: ProductTestSummary) => !app || test.appMapId === app;
  const toReview = inbox.data?.entries
    .filter((entry) => !app || entry.appMapId === app)
    .reduce((total, entry) => total + entry.items.length, 0);
  const failing = all.filter(
    (test) => inApp(test) && !isTestDraft(test) && runStateOf(test.recentRun) === "failed",
  );

  const plans = useMemo(
    () =>
      (suites.data ?? [])
        .filter((suite) => !app || suite.appMapId === app)
        .map((suite, index) => {
          const members = suite.tests.flatMap((member) => {
            const test = byKey.get(`${suite.appMapId}:${member.id}`);
            return test ? [test] : [];
          });
          const last = Math.max(0, ...members.map((test) => runTime(test.recentRun)));
          const schedule = schedules[(suites.data ?? []).indexOf(suite)]?.data?.find(
            (item) => item.enabled,
          );
          return { suite, members, last, schedule, index };
        })
        .sort((left, right) => right.last - left.last || left.index - right.index),
    [app, byKey, schedules, suites.data],
  );
  const matchingPlans = plans.filter(
    ({ suite, members }) =>
      !deferredQuery ||
      `${suite.name} ${suite.appName} ${members.map((test) => test.name).join(" ")}`
        .toLocaleLowerCase()
        .includes(deferredQuery),
  );
  const scoped = all.filter(inApp);
  const drafts = scoped.filter(isTestDraft);
  const recordingDrafts = (recordings.data ?? []).filter((draft) => !app || draft.appMapId === app);
  const matchingRecordings =
    view === "drafts"
      ? recordingDrafts.filter(
          (draft) => !deferredQuery || draft.name.toLocaleLowerCase().includes(deferredQuery),
        )
      : [];
  const saved = scoped.filter((test) => !isTestDraft(test));
  const testCount = all.filter(inApp).length;

  const codeResults = view === "tests" && !app && result === "all" ? codeMatches : 0;
  const flat = Boolean(deferredQuery) || result !== "all";
  const matches = all
    .filter(
      (test) =>
        inApp(test) &&
        (view === "drafts" ? isTestDraft(test) : !isTestDraft(test)) &&
        matchesResult(test, result) &&
        (!deferredQuery ||
          `${test.name} ${test.appName}`.toLocaleLowerCase().includes(deferredQuery)),
    )
    .sort((left, right) => runTime(right.recentRun) - runTime(left.recentRun));

  const showMatches = Boolean(tests.data) && view !== "plans" && flat;
  const matchKind = view === "drafts" ? "draft" : "test";
  const matchCount = matches.length + matchingRecordings.length + codeResults;
  const returnFocus = useCollectionReturnFocus(
    "relay:focus:/tests",
    tests.data ? `${view}:${flat}:${matches.length}:${plans.length}` : undefined,
    "/tests/",
  );

  function updateSearch(next: {
    q?: string;
    result?: ResultFilter;
    view?: LibraryView;
    e2eProject?: string;
  }) {
    void navigate({
      replace: true,
      search: (previous) => ({
        ...previous,
        ...("e2eProject" in next ? { e2eProject: next.e2eProject } : {}),
        ...(next.view === undefined
          ? {}
          : {
              view: next.view === "tests" ? undefined : next.view,
              plan: undefined,
              planApp: undefined,
            }),
        ...(next.q === undefined ? {} : { q: next.q || undefined }),
        ...(next.result === undefined
          ? {}
          : { result: next.result === "all" ? undefined : next.result }),
      }),
    });
  }

  const libraryEmpty =
    Boolean(tests.data) && !testCount && (app || !codeTestCount) && view === "tests" && !flat;
  const searchLabel =
    view === "plans" ? "Search plans" : view === "drafts" ? "Search drafts" : "Search tests";

  return (
    <LibraryPage onClickCapture={returnFocus.onClickCapture}>
      <PageHeader
        title="Tests"
        description={
          libraryEmpty && !app
            ? undefined
            : "Record or describe a flow, then run it again after each change."
        }
        actions={
          <>
            <Button variant="outline" onClick={() => setE2EOpen(true)}>
              Import code tests
            </Button>
            {/* One main action per tab: plans are created where plans are listed. */}
            {view === "plans" ? (
              <NewPlanDialog {...(app ? { appId: app } : {})} />
            ) : (
              <Button
                nativeButton={false}
                variant={libraryEmpty && !app ? "outline" : "default"}
                render={<Link to="/tests/new" search={{ app: app || undefined }} />}
              >
                <Plus aria-hidden="true" /> New test
              </Button>
            )}
          </>
        }
      />

      <AttentionStrip
        app={app}
        toReview={toReview}
        failing={failing.length}
        inProgress={inProgress}
        onShowFailing={() => {
          setQuery("");
          updateSearch({ q: "", result: "failed", view: "tests" });
        }}
      />

      <Tabs
        value={view}
        onValueChange={(value) => updateSearch({ view: value as LibraryView, result: "all" })}
      >
        <TabsList variant="line" aria-label="Test library" className="h-11 gap-3">
          {(
            [
              ["tests", "Tests", saved.length + (app ? 0 : codeTestCount)],
              ["plans", "Plans", plans.length],
              ["drafts", "Drafts", drafts.length + recordingDrafts.length],
            ] as const
          )
            .filter(([value, , count]) => !libraryEmpty || value === "tests" || count > 0)
            .map(([value, label, count]) => (
              <TabsTrigger
                key={value}
                value={value}
                data-library-view={value}
                className="min-h-10 px-2 transition-colors"
              >
                {label}
                <span className="text-xs text-muted-foreground tabular-nums">
                  {(value === "plans" ? suites.data : tests.data) ? count : ""}
                </span>
              </TabsTrigger>
            ))}
        </TabsList>
        <TabsContent value={view}>
          {/* Nothing to search yet: the empty state carries the one next step. */}
          {libraryEmpty && !query ? null : (
            <div className="mt-4 flex">
              <LibrarySearch
                id="test-library-search"
                label={searchLabel}
                placeholder={searchLabel}
                value={query}
                onChange={(next) => {
                  setQuery(next);
                  updateSearch({ q: next });
                }}
              />
            </div>
          )}

          <section aria-label={showMatches ? `Matching ${matchKind}s` : undefined}>
            {showMatches ? (
              <div className="mt-3 flex items-center justify-between gap-3">
                <p className="text-sm text-muted-foreground">
                  {matchCount} {matchKind}
                  {matchCount === 1 ? "" : "s"}
                  {result === "failed" ? " failing" : ""}
                </p>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    setQuery("");
                    updateSearch({ q: "", result: "all" });
                  }}
                >
                  <X aria-hidden="true" /> Clear
                </Button>
              </div>
            ) : null}
            <E2EProjectLibrary
              open={e2eOpen}
              onOpenChange={setE2EOpen}
              search={deferredQuery}
              onCount={setCodeTestCount}
              onMatchCount={setCodeMatches}
              visible={view === "tests" && !app && result === "all"}
              initialProjectId={
                typeof search.e2eProject === "string" ? search.e2eProject : undefined
              }
              onProjectClose={() => updateSearch({ e2eProject: undefined })}
            />

            {showMatches ? (
              <div className="mt-4">
                <RecordingDraftList drafts={matchingRecordings} />
                {matches.length ? (
                  <TestList tests={matches} shared={shared} showAppName={!app} />
                ) : !codeResults &&
                  !matchingRecordings.length &&
                  (view !== "drafts" || (!recordings.isPending && !recordings.isError)) ? (
                  <EmptyState
                    title={view === "drafts" ? "No matching drafts" : "No matching tests"}
                    detail="Try another search or clear the filter."
                  />
                ) : null}
              </div>
            ) : null}
          </section>
          {tests.isPending ? <PageLoading label="Loading tests…" /> : null}
          <RecordingProblem
            error={tests.data === undefined ? tests.error : null}
            onRetry={() => void tests.refetch()}
            retrying={tests.isFetching}
            layout="centered"
          />

          {view === "plans" ? (
            <PlanLibraryQueryState
              state={
                suites.isError ? "error" : suites.isPending && !tests.isPending ? "loading" : null
              }
              retrying={suites.isFetching}
              onRetry={() => void suites.refetch()}
            />
          ) : null}

          {view === "drafts" ? (
            <>
              {recordings.isPending ? <PageLoading label="Loading saved drafts…" /> : null}
              {recordings.isError ? (
                <div
                  role="alert"
                  className="mt-4 flex flex-wrap items-center gap-2 rounded-lg bg-muted/40 px-3 py-2 text-sm"
                >
                  <CircleX className="size-4 text-destructive" aria-hidden="true" />
                  <span className="flex-1">Couldn’t load saved recording drafts.</span>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={recordings.isFetching}
                    onClick={() => void recordings.refetch()}
                  >
                    {recordings.isFetching ? "Loading…" : "Try again"}
                  </Button>
                </div>
              ) : null}
            </>
          ) : null}

          {libraryEmpty && !app ? (
            <FirstTest />
          ) : libraryEmpty ? (
            <EmptyState
              title="No tests for this app yet"
              detail="Record a flow in your app or describe the steps you want Relay to check."
              action={
                <Button
                  nativeButton={false}
                  render={<Link to="/tests/new" search={{ app: app || undefined }} />}
                >
                  <Plus aria-hidden="true" /> New test
                </Button>
              }
            />
          ) : null}

          {tests.data && (testCount > 0 || view === "drafts") && !flat && view !== "plans" ? (
            <section aria-labelledby="loose-heading" className="mt-4">
              <h2 id="loose-heading" className="sr-only">
                {view === "drafts" ? "Draft tests" : "All tests"}
              </h2>
              <RecordingDraftList drafts={matchingRecordings} />
              {matches.length ? (
                <TestList tests={matches} shared={shared} showAppName={!app} />
              ) : !matchingRecordings.length &&
                (view !== "drafts" || (!recordings.isPending && !recordings.isError)) ? (
                <EmptyState
                  title={view === "drafts" ? "No unfinished tests" : "No recorded tests yet"}
                  detail={
                    view === "drafts"
                      ? "Saved recordings and unrecorded tests appear here."
                      : "Create a test, or finish recording one of your drafts."
                  }
                />
              ) : null}
            </section>
          ) : null}
          {tests.data && suites.data && view === "plans" ? (
            <section aria-labelledby="plans-heading" className="mt-4">
              <h2 id="plans-heading" className="sr-only">
                Test plans
              </h2>
              {matchingPlans.length ? (
                <ul className="m-0 grid list-none divide-y divide-border overflow-hidden rounded-xl border border-border bg-card p-0">
                  {matchingPlans.map(({ suite, members, last, schedule }) => (
                    <PlanGroup
                      key={`${suite.appMapId}:${suite.id}`}
                      suite={suite}
                      members={members}
                      last={last}
                      shared={shared}
                      {...(schedule ? { schedule } : {})}
                    />
                  ))}
                </ul>
              ) : (
                <EmptyState
                  title={deferredQuery ? "No matching plans" : "No plans yet"}
                  detail={
                    deferredQuery
                      ? "Try another search."
                      : "Group tests into a plan to run them together."
                  }
                  action={
                    deferredQuery ? undefined : <NewPlanDialog {...(app ? { appId: app } : {})} />
                  }
                />
              )}
            </section>
          ) : null}
        </TabsContent>
      </Tabs>
    </LibraryPage>
  );
}

type InProgress = {
  label: string;
  action: string;
  paused?: boolean;
  to: "recording" | "run";
  id: string;
};

/**
 * Work this person started that is still going: a recording or a run. With an
 * App chosen, work that belongs to another App stays out; a recording whose App
 * is not known yet is kept so it cannot be lost.
 */
function useInProgress(app: string): InProgress[] {
  const { platform, productService, catalogService } = useRouteContext({
    from: "__root__",
  });
  const recording = useQuery({
    queryKey: recordingQueryKeys.pointer,
    queryFn: async () => (await readWorkflowPointer(platform)) ?? null,
    staleTime: Infinity,
  });
  const recordingState = useQuery({
    queryKey: recordingQueryKeys.workflow(recording.data ?? "inactive"),
    queryFn: () => productService.inspect(recording.data!),
    enabled: Boolean(recording.data),
    staleTime: 15_000,
  });
  const runPointer = useQuery({
    queryKey: runQueryKeys.pointer,
    queryFn: async () => (await readRunPointer(platform)) ?? null,
    staleTime: Infinity,
  });
  const runs = useQuery({
    queryKey: [...catalogQueryKeys.runs, "active"],
    queryFn: () => catalogService.listRuns({ view: "active" }),
    staleTime: 15_000,
    retry: false,
  });
  const items: InProgress[] = [];
  const stage = recordingState.data?.snapshot?.stage;
  const recordingApp = recordingState.data?.snapshot?.frozen?.appMapId;
  if (
    recording.data &&
    stage &&
    stage !== "committed" &&
    stage !== "cancelled" &&
    (!app || !recordingApp || recordingApp === app)
  ) {
    items.push({
      label: recordingState.data?.snapshot?.frozen?.title ?? "Recording",
      action: stage === "reviewing" ? "Review steps" : "Continue recording",
      to: "recording",
      id: recording.data,
    });
  }
  const run = runs.data?.find(
    (item) =>
      item.id === runPointer.data?.runId &&
      isActiveRunPhase(item.phase) &&
      (!app || item.appMapId === app),
  );
  if (run)
    items.push({
      label: run.testName ?? run.title,
      action: run.phase === "paused" ? "Open paused run" : "Watch",
      paused: run.phase === "paused",
      to: "run",
      id: run.id,
    });
  return items;
}

function AttentionStrip({
  app,
  toReview,
  failing,
  inProgress,
  onShowFailing,
}: {
  app: string;
  toReview: number | undefined;
  failing: number;
  inProgress: readonly InProgress[];
  onShowFailing(): void;
}) {
  if (!toReview && !failing && !inProgress.length) return null;
  const chip =
    "flex min-h-11 items-center gap-2.5 rounded-xl border px-3.5 py-2 text-sm font-medium outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <div className="mb-5 flex flex-wrap gap-2" aria-label="Needs you">
      {inProgress.map((item) => (
        <Link
          key={item.id}
          className={`${chip} border-brand/30 bg-brand-soft text-foreground hover:border-brand/60`}
          {...(item.to === "recording"
            ? {
                to: "/recordings/$recordingId",
                params: { recordingId: item.id },
              }
            : { to: "/runs/$runId", params: { runId: item.id } })}
        >
          <CircleDot
            className={
              item.paused
                ? "size-4 text-warning-foreground"
                : "size-4 animate-pulse text-brand motion-reduce:animate-none"
            }
            aria-hidden="true"
          />
          <span className="max-w-64 truncate">{item.label}</span>
          <span className="text-brand">{item.action}</span>
        </Link>
      ))}
      {toReview ? (
        <Link
          to="/review"
          search={app ? { app } : undefined}
          className={`${chip} border-border bg-card hover:border-warning/60 hover:bg-warning/5`}
        >
          <Eye className="size-4 text-warning-foreground" aria-hidden="true" />
          {toReview} {toReview === 1 ? "screenshot" : "screenshots"} to review
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
        </Link>
      ) : null}
      {failing ? (
        <button
          type="button"
          onClick={onShowFailing}
          className={`${chip} border-border bg-card hover:border-destructive/50 hover:bg-destructive/5`}
        >
          <CircleX className="size-4 text-destructive" aria-hidden="true" />
          {failing} {failing === 1 ? "test" : "tests"} failing
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
}

function PlanGroup({
  suite,
  members,
  last,
  schedule,
  shared,
}: {
  suite: ProductSuite;
  members: readonly ProductTestSummary[];
  last: number;
  schedule?: ProductPlanSchedule;
  shared: ReadonlySet<string>;
}) {
  const search = routeApi.useSearch() as { plan?: unknown; planApp?: unknown };
  const navigate = useNavigate({ from: "/tests" });
  const open = search.plan === suite.id && search.planApp === suite.appMapId;
  const states: RunState[] = suite.tests.map((member) =>
    runStateOf(members.find((test) => test.id === member.id)?.recentRun),
  );
  const panelId = `plan-${suite.appMapId}-${suite.id}`;
  return (
    <li className="overflow-hidden">
      <div className={`flex items-center gap-3 py-3 pr-2 pl-2 ${libraryRowSurface}`}>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() =>
            void navigate({
              search: (previous) => ({
                ...previous,
                plan: open ? undefined : suite.id,
                planApp: open ? undefined : suite.appMapId,
              }),
              replace: true,
            })
          }
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg p-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronRight
            className={`size-4 shrink-0 text-muted-foreground transition-transform duration-150 ease-out ${open ? "rotate-90" : ""}`}
            aria-hidden="true"
          />
          <span className="grid min-w-0 flex-1 gap-0.5">
            <strong className="text-sm font-medium text-pretty">{suite.name}</strong>
            <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
              {suite.appName} · {suite.tests.length} {suite.tests.length === 1 ? "test" : "tests"}
              {schedule ? (
                <>
                  {" · "}
                  <Clock className="size-3 shrink-0" aria-hidden="true" />
                  {scheduleLabel(schedule)}
                </>
              ) : null}
              {last ? ` · ${relativeTime(last)}` : ""}
            </span>
          </span>
          <span className="hidden w-56 shrink-0 md:block">
            <PlanResultSummary states={states} />
          </span>
        </button>
        <Button
          nativeButton={false}
          variant="ghost"
          size="sm"
          render={
            <Link
              to="/apps/$appId/suites/$suiteId"
              params={{ appId: suite.appMapId, suiteId: suite.id }}
            />
          }
        >
          <Play aria-hidden="true" /> Run all
        </Button>
      </div>
      {open ? (
        <div id={panelId} className="pb-3 pl-5">
          <div className="px-4 pt-3 md:hidden">
            <PlanResultSummary states={states} />
          </div>
          <TestList tests={members} shared={shared} bare plan={suite} />
        </div>
      ) : null}
    </li>
  );
}

function scheduleLabel(schedule: ProductPlanSchedule): string {
  if (schedule.hour === undefined) return "Scheduled";
  const time = new Date(2000, 0, 1, schedule.hour).toLocaleTimeString(undefined, {
    hour: "numeric",
  });
  return `Daily ${time}`;
}
