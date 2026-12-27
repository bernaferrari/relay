import { useMemo, useState, type CSSProperties } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useRouteContext } from "@tanstack/react-router";
import type { ProductRunSummary as Run } from "@relay/product/catalog";
import { Button } from "@relay/ui-react/components/button";
import { ChevronRight } from "lucide-react";
import {
  compareFailures,
  type FailureComparison,
  coverageRows,
  groupFailures,
  platformTitle,
  type CoverageRow,
} from "../data/run-insights";
import { catalogQueryKeys } from "../data/catalog-queries";
import { libraryRowSurface } from "../components/library-row-styles";
import { RunHistoryDots } from "../components/run-history-dots";
import { StatusPill, runStateOf } from "../components/run-status";
import { EmptyState } from "../components/product-patterns";
import { RunComparison } from "./run-comparison";
import { relativeTime } from "../lib/relative-time";
import { PageLoading, RecordingProblem, RefreshProblem } from "./recording-shared";

const rowStyle =
  libraryRowSurface +
  " flex min-h-14 min-w-0 items-center justify-between gap-3 px-4 py-3 text-sm focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring";
const pageSize = 50;

function MoreRows({ total, limit, more }: { total: number; limit: number; more: () => void }) {
  if (limit >= total) return null;
  return (
    <Button variant="outline" size="sm" className="justify-self-center" onClick={more}>
      Show {Math.min(total - limit, pageSize)} more
    </Button>
  );
}

function CoverageStatus({ state }: { state: CoverageRow["state"] }) {
  if (state === "stale") return <StatusPill state="review" label="Test changed" />;
  if (state === "flaky") return <StatusPill state="review" label="Flaky" />;
  return <StatusPill state={state} />;
}

function CoverageResult({ row, returnTo }: { row: CoverageRow; returnTo: string }) {
  const { run, test } = row;
  const subtitle = [
    row.app,
    row.platform,
    row.target,
    run ? relativeTime(run.finishedAt ?? run.queuedAt) : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
  const content = (
    <>
      <span className="grid min-w-0 gap-1">
        <span className="truncate font-medium" title={row.name}>
          {row.name}
        </span>
        <span className="truncate text-xs text-muted-foreground" title={subtitle}>
          {subtitle}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-2">
        <span className="hidden lg:block">
          <RunHistoryDots states={row.history.slice(0, 6).reverse().map(runStateOf)} />
        </span>
        <CoverageStatus state={row.state} />
        {run || test ? (
          <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
        ) : null}
      </span>
    </>
  );
  if (run)
    return (
      <Link to="/runs/$runId" params={{ runId: run.id }} search={{ returnTo }} className={rowStyle}>
        {content}
      </Link>
    );
  if (test)
    return (
      <Link
        to="/tests/$testId"
        params={{ testId: test.id }}
        search={{ app: test.appMapId, returnTo }}
        className={rowStyle}
      >
        {content}
      </Link>
    );
  return <div className={rowStyle}>{content}</div>;
}

export function RunCoverage({
  runs,
  app,
  testId,
  build,
  query,
}: {
  runs: readonly Run[];
  app: string;
  testId: string;
  build: string;
  query: string;
}) {
  const location = useLocation();
  const { catalogService } = useRouteContext({ from: "__root__" });
  const [limit, setLimit] = useState(pageSize);
  const tests = useQuery({
    queryKey: catalogQueryKeys.tests,
    queryFn: () => catalogService.listTests(),
    staleTime: 10_000,
  });
  const rows = useMemo(
    () =>
      coverageRows(
        (tests.data ?? []).filter(
          (test) => (!app || test.appMapId === app) && (!testId || test.id === testId),
        ),
        runs,
        build,
        query,
      ),
    [tests.data, app, testId, runs, build, query],
  );
  if (tests.isPending) return <PageLoading label="Loading saved tests…" />;
  if (!tests.data)
    return (
      <RecordingProblem
        error={tests.error}
        onRetry={() => void tests.refetch()}
        retrying={tests.isFetching}
        layout="centered"
      />
    );
  const passed = rows.filter((row) => row.state === "passed").length;
  const untested = rows.filter((row) => row.state === "not-run").length;
  const attention = rows.length - passed - untested;
  return (
    <section aria-label="Test coverage" className="mt-5 grid min-w-0 gap-4">
      {tests.isError ? (
        <RefreshProblem
          subject="tests"
          onRetry={() => void tests.refetch()}
          retrying={tests.isFetching}
        />
      ) : null}
      {!rows.length ? (
        <EmptyState
          title={query ? "No matching tests" : "No tests to measure"}
          detail={
            query
              ? "Try another test, app, or platform."
              : "Save a test or run a code project to see coverage."
          }
        />
      ) : (
        <>
          <div className="grid gap-2" aria-live="polite">
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 tabular-nums">
              <h2 className="text-base font-semibold">
                {passed} of {rows.length} passing
              </h2>
              <span className="text-xs text-muted-foreground">
                {attention} need attention · {untested} not run
              </span>
            </div>
            <div className="flex h-1.5 gap-0.5 overflow-hidden rounded-full" aria-hidden="true">
              {passed > 0 ? (
                <div
                  className="flex-(--share) bg-success"
                  style={{ "--share": passed } as CSSProperties}
                />
              ) : null}
              {attention > 0 ? (
                <div
                  className="flex-(--share) bg-warning"
                  style={{ "--share": attention } as CSSProperties}
                />
              ) : null}
              {untested > 0 ? (
                <div
                  className="flex-(--share) bg-muted-foreground/25"
                  style={{ "--share": untested } as CSSProperties}
                />
              ) : null}
            </div>
            <p className="text-xs leading-5 text-muted-foreground">
              Each saved test and observed setup counts once.{" "}
              {build
                ? "Only results from this build count."
                : "Latest results can come from different builds."}
            </p>
          </div>
          <ul className="min-w-0 divide-y overflow-hidden rounded-xl border bg-card">
            {rows.slice(0, limit).map((row) => (
              <li key={row.key}>
                <CoverageResult row={row} returnTo={location.href} />
              </li>
            ))}
          </ul>
          <MoreRows total={rows.length} limit={limit} more={() => setLimit((n) => n + pageSize)} />
        </>
      )}
    </section>
  );
}

function ComparisonLinks({
  runId,
  comparison,
  returnTo,
}: {
  runId: string;
  comparison?: FailureComparison;
  returnTo: string;
}) {
  const { runService } = useRouteContext({ from: "__root__" });
  const pass = comparison?.earlier ?? comparison?.later;
  if (!comparison || !pass) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 pb-2 text-xs">
      <RunComparison
        previous={pass.id}
        later={!comparison.earlier}
        report={runId}
        service={runService}
      />
      {(["earlier", "later"] as const).map((side) => {
        const pass = comparison[side];
        if (!pass) return null;
        const when = relativeTime(pass.finishedAt!);
        return (
          <Link
            key={side}
            to="/runs/$runId"
            params={{ runId: pass.id }}
            search={{ returnTo }}
            className="rounded py-1 font-medium text-brand underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring"
            title={new Date(pass.finishedAt!).toLocaleString()}
          >
            {side === "earlier" ? "Previous pass" : "Passed later"} · {when}
          </Link>
        );
      })}
    </div>
  );
}

function Finding({
  group,
  comparisons,
  returnTo,
}: {
  comparisons: ReadonlyMap<string, FailureComparison>;
  group: ReturnType<typeof groupFailures>[number];
  returnTo: string;
}) {
  const [limit, setLimit] = useState(5);
  const first = group.runs[0]!;
  const { buildId, sourceRevision, appVersion, artifactDigest } = first.executionIdentity ?? {};
  const scope = [
    group.app,
    platformTitle(first.platform),
    buildId ?? sourceRevision?.slice(0, 10),
    appVersion ? "Version " + appVersion : undefined,
    artifactDigest?.slice(0, 12),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <article className="min-w-0 overflow-hidden rounded-xl border bg-card">
      <div className="grid gap-2 px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">{group.title}</h3>
          <span className="text-xs wrap-anywhere text-muted-foreground">{scope}</span>
        </div>
        {group.reason ? <p className="text-sm wrap-anywhere">{group.reason}</p> : null}
        <p className="text-xs leading-5 text-muted-foreground">{group.action}</p>
      </div>
      <ul className="divide-y border-t">
        {group.runs.slice(0, limit).map((run) => (
          <li key={run.id}>
            <Link
              to="/runs/$runId"
              params={{ runId: run.id }}
              search={{ returnTo }}
              className={rowStyle}
            >
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate font-medium">{run.testName ?? run.title}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {[run.targetName, relativeTime(run.finishedAt ?? run.queuedAt)]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </span>
              <span className="flex shrink-0 items-center gap-2">
                <StatusPill state={runStateOf(run)} />
                <ChevronRight className="size-4 text-muted-foreground" aria-hidden="true" />
              </span>
            </Link>
            <ComparisonLinks
              runId={run.id}
              comparison={comparisons.get(run.id)}
              returnTo={returnTo}
            />
          </li>
        ))}
      </ul>
      {group.runs.length > limit ? (
        <div className="grid border-t p-2">
          <MoreRows
            total={group.runs.length}
            limit={limit}
            more={() => setLimit((n) => n + pageSize)}
          />
        </div>
      ) : null}
    </article>
  );
}

export function RunInvestigations({
  runs,
  query,
  includeHistory,
  onHistoryChange,
}: {
  runs: readonly Run[];
  query: string;
  includeHistory: boolean;
  onHistoryChange: (include: boolean) => void;
}) {
  const location = useLocation();
  const [limit, setLimit] = useState(pageSize);
  const comparisons = useMemo(() => compareFailures(runs), [runs]);
  const all = useMemo(() => groupFailures(runs, query), [runs, query]);
  const later = all.reduce(
    (n, group) => n + group.runs.filter((run) => comparisons.get(run.id)?.later).length,
    0,
  );
  const groups =
    includeHistory || !later
      ? all
      : all
          .flatMap((group) => {
            const active = group.runs.filter((run) => !comparisons.get(run.id)?.later);
            return active.length ? [{ ...group, runs: active }] : [];
          })
          .sort((a, b) => b.runs.length - a.runs.length);
  const count = groups.reduce((n, group) => n + group.runs.length, 0);
  if (!all.length)
    return (
      <EmptyState
        title={query ? "No matching failures" : "No failures to investigate"}
        detail={
          query
            ? "Try a different test or failure description."
            : "Failed and blocked runs appear here."
        }
      />
    );
  return (
    <section className="mt-5 grid min-w-0 gap-3" aria-label="Investigations">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold tabular-nums">
          {count} {count === 1 ? "run" : "runs"} · {groups.length}{" "}
          {groups.length === 1 ? "finding" : "findings"}
        </h2>
        {later ? (
          <Button
            variant="outline"
            size="sm"
            className="tabular-nums"
            onClick={() => onHistoryChange(!includeHistory)}
          >
            {includeHistory ? "Hide" : "Show"} {later} with a later pass
          </Button>
        ) : null}
      </div>
      {!groups.length ? (
        <EmptyState
          title="All had a later pass"
          detail="Each failure has a later passing run on the same setup. Show the earlier failures to compare evidence."
        />
      ) : null}
      {groups.slice(0, limit).map((group) => (
        <Finding key={group.key} comparisons={comparisons} group={group} returnTo={location.href} />
      ))}
      <MoreRows total={groups.length} limit={limit} more={() => setLimit((n) => n + pageSize)} />
    </section>
  );
}
