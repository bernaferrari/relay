/** @jsxImportSource react */
import type { ProductTestPlatform, ProductTestSummary } from "@relay/product/catalog";
import { Badge } from "@relay/ui-react/components/badge";
import { Button } from "@relay/ui-react/components/button";
import { Link, useLocation } from "@tanstack/react-router";
import { Play } from "lucide-react";
import { ReadinessMark } from "../components/product-patterns";
import { StatusPill, runStateOf } from "../components/run-status";
import { libraryRowSurface } from "../components/library-row-styles";
import { RunHistoryDots } from "../components/run-history-dots";
import { TestThumb } from "../components/test-thumb";
import type { ProductSuite } from "../data/suite-profile-product-service";
import { isTestDraft, testLibraryName, runTime, relativeTime } from "./test-library-presentation";

export function TestLibraryList({
  tests,
  shared,
  bare = false,
  showAppName = true,
  plan,
}: {
  tests: readonly ProductTestSummary[];
  shared: ReadonlySet<string>;
  bare?: boolean;
  showAppName?: boolean;
  plan?: ProductSuite;
}) {
  const returnTo = useLocation({ select: (location) => location.href });
  return (
    <ul
      className={`m-0 grid list-none divide-y divide-border p-0 ${bare ? "" : "overflow-hidden rounded-xl border border-border bg-card"}`}
    >
      {tests.map((test) => (
        <TestRow
          key={`${test.appMapId}:${test.id}`}
          test={shared.has(test.id) ? { ...test, sharedId: true } : test}
          showAppName={showAppName && !bare}
          plan={plan}
          returnTo={returnTo}
        />
      ))}
    </ul>
  );
}

function TestRow({
  test,
  returnTo,
  showAppName,
  plan,
}: {
  returnTo: string;
  test: ProductTestSummary & { sharedId?: boolean };
  showAppName: boolean;
  plan?: ProductSuite;
}) {
  const draft = isTestDraft(test);
  const recent = test.recentRun;
  const state = test.status === "needs-review" ? undefined : runStateOf(recent);
  const persistentAction = test.status === "needs-review" || draft;
  const search = {
    ...(test.sharedId ? { app: test.appMapId } : {}),
    ...(plan ? { plan: plan.id, planApp: plan.appMapId } : { returnTo }),
  };
  return (
    <li>
      <div
        className={`group/test-row relative grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 pr-3 ${libraryRowSurface}`}
      >
        <Link
          to="/tests/$testId"
          params={{ testId: test.id }}
          search={search}
          className="flex min-h-12 min-w-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 pl-3 focus-visible:relative focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-ring"
        >
          <span className="flex min-w-0 flex-1 basis-48 items-center gap-3">
            <TestThumb {...(test.thumbnailUri ? { uri: test.thumbnailUri } : {})} />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <strong className="text-sm font-normal text-foreground text-pretty">
                {testLibraryName(test)}
              </strong>
              <span className="flex min-w-0 flex-wrap items-center gap-x-1.5 text-xs text-muted-foreground">
                {showAppName ? <span>{test.appName}</span> : null}
                {test.platform ? (
                  <Badge variant="metadata">{platformLabel(test.platform)}</Badge>
                ) : null}
                {showAppName || test.platform ? <span aria-hidden="true">·</span> : null}
                <span>
                  {test.stepCount} {test.stepCount === 1 ? "step" : "steps"}
                </span>
                {recent?.targetName ? (
                  <span className="max-w-48 truncate" title={recent.targetName}>
                    · {recent.targetName}
                  </span>
                ) : null}
                {test.recentResults ? (
                  <RunHistoryDots states={test.recentResults.map(runStateOf)} />
                ) : null}
                {recent?.captureSummary?.pending ? (
                  <span className="text-warning-foreground">
                    · {recent.captureSummary.pending} to review
                  </span>
                ) : null}
              </span>
            </span>
          </span>
          <span
            className={`flex min-w-0 items-center text-xs text-muted-foreground [&_[data-slot=status-pill]]:bg-transparent [&_[data-slot=status-pill]]:p-0 [&_[data-slot=badge]]:border-0 [&_[data-slot=badge]]:bg-transparent [&_[data-slot=badge]]:p-0`}
          >
            {/* Every draft is unrecorded; the Drafts tab and "Edit draft" already say so. */}
            {draft ? null : test.status !== "ready" ? (
              <ReadinessMark
                status={test.status}
                name={test.name}
                {...(test.setupIssue ? { issue: test.setupIssue } : {})}
              />
            ) : state ? (
              <>
                {test.flaky && state !== "running" && state !== "paused" ? (
                  <span
                    className="mr-2 rounded-full border border-warning/40 px-1.5 py-0.5 text-xs text-warning-foreground"
                    title="Recent runs keep flipping between passing and failing"
                  >
                    Flaky
                  </span>
                ) : null}
                <StatusPill state={state} />
                {recent && state !== "running" && state !== "paused" ? (
                  <span className="ml-1.5 w-14 tabular-nums text-muted-foreground/80">
                    · {relativeTime(runTime(recent)).replace(/ ago$/u, "")}
                  </span>
                ) : null}
              </>
            ) : null}
          </span>
        </Link>
        <span className="justify-self-end">
          <Button
            nativeButton={false}
            variant={persistentAction ? "ghost" : "outline"}
            size="sm"
            className={persistentAction ? "min-h-9" : "min-h-8 gap-1.5"}
            {...(persistentAction ? {} : { "aria-label": `Run ${test.name}` })}
            render={
              <Link
                to="/tests/$testId"
                params={{ testId: test.id }}
                search={persistentAction ? search : { setup: "run", ...search }}
              />
            }
          >
            {persistentAction ? (
              draft ? (
                "Edit draft"
              ) : (
                "Review steps"
              )
            ) : (
              <>
                <Play aria-hidden="true" className="size-3.5" /> Run
              </>
            )}
          </Button>
        </span>
      </div>
    </li>
  );
}

function platformLabel(platform: ProductTestPlatform): string {
  return platform === "web" ? "Web" : platform === "ios" ? "iOS" : "Android";
}
