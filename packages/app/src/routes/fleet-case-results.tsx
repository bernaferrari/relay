import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { FleetJob, FleetShard } from "@relay/protocol";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import type { FleetService } from "../data/fleet-service";
import { InspectTest } from "./fleet-inspection";
import { plural } from "./fleet-summary";

export function BatchResults({
  read,
  inspect,
  job,
  batch,
}: {
  inspect?: FleetService["inspect"];
  read: NonNullable<FleetService["cases"]>;
  job: FleetJob;
  batch: FleetShard;
}) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(10);
  const [search, setSearch] = useState("");
  const results = useQuery({
    queryKey: ["fleet", "cases", job.id, job.digest, batch.index, batch.updatedAt],
    enabled: open,
    queryFn: () => read(job.id, batch.index, job.digest),
    staleTime: 60000,
    gcTime: 0,
    retry: false,
  });
  const list = results.data?.tests ?? [];
  const matching = open
    ? list
        .filter((test) => (test.status + " " + test.caseHash).includes(search.toLowerCase().trim()))
        .sort(
          (a, b) =>
            Number(a.status === "passed") - Number(b.status === "passed") ||
            b.durationMs - a.durationMs,
        )
    : [];
  const Icon = open ? ChevronDown : ChevronRight;
  return (
    <div className="min-w-0">
      <Button
        className="-ml-2 min-h-11"
        size="sm"
        variant="ghost"
        aria-expanded={open}
        aria-label={(open ? "Hide" : "View") + " results for batch " + batch.index}
        onClick={() => setOpen(!open)}
      >
        <Icon aria-hidden="true" />
        {open ? "Hide results" : "View results"}
      </Button>
      {open &&
        (results.isError ? (
          <div role="alert" className="grid justify-items-start gap-2 text-sm">
            Results are unavailable. Check the coordinator and retention settings.
            <Button variant="outline" className="min-h-11" onClick={() => void results.refetch()}>
              Try again
            </Button>
          </div>
        ) : results.isPending ? (
          <p role="status" className="text-sm text-muted-foreground">
            Loading results…
          </p>
        ) : (
          <div className="grid min-w-0 gap-2 pb-3">
            <p className="text-xs leading-5 text-muted-foreground">
              Match test IDs with the JUnit report. Titles and inputs stay private.
            </p>
            {list.length > 6 && (
              <Input
                className="h-11 text-base md:text-sm"
                type="search"
                aria-label={"Filter batch " + batch.index}
                placeholder="Filter by test ID or result"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setLimit(10);
                }}
              />
            )}
            <ul className="min-w-0 divide-y rounded-lg border">
              {matching.slice(0, limit).map((t) => (
                <li key={t.caseHash} className="grid min-w-0 gap-1 px-3 py-2">
                  <div className="flex flex-wrap items-center justify-between gap-1 text-xs">
                    <strong className="inline-flex items-center gap-2 font-medium">
                      <span
                        aria-hidden="true"
                        className={
                          "size-2 rounded-full " +
                          (t.status === "passed"
                            ? "bg-success"
                            : t.status === "blocked"
                              ? "bg-warning"
                              : "bg-destructive")
                        }
                      />
                      {t.status === "passed"
                        ? "Passed"
                        : t.status === "blocked"
                          ? "Blocked"
                          : "Review"}
                    </strong>
                    <span className="tabular-nums">
                      {t.durationMs < 1000
                        ? t.durationMs + " ms"
                        : (t.durationMs / 1000).toFixed(1) + " s"}
                    </span>
                  </div>
                  <span className="text-xs text-muted-foreground">
                    {[
                      plural(t.attempts, "attempt"),
                      plural(t.steps, "step"),
                      t.failedStep ? "Failed at step " + t.failedStep : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                  <code
                    className="truncate text-xs text-muted-foreground select-all"
                    title={t.caseHash}
                  >
                    {t.caseHash}
                  </code>
                  {inspect && (
                    <InspectTest
                      focus={{
                        jobId: job.id,
                        digest: job.digest,
                        index: batch.index,
                        caseHash: t.caseHash,
                      }}
                      read={inspect}
                    />
                  )}
                </li>
              ))}
              {!matching.length && <li className="p-3 text-sm">No matching tests.</li>}
            </ul>
            {matching.length > limit && (
              <Button
                className="min-h-11"
                variant="outline"
                onClick={() => setLimit((n) => n + 25)}
              >
                Show more results
              </Button>
            )}
          </div>
        ))}
    </div>
  );
}
