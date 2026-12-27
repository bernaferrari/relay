import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import { ArrowUpRight, ChevronLeft, ChevronRight, Search } from "lucide-react";
import type { E2EExecution } from "@relay/protocol";
import { StatusPill } from "../components/run-status";
import { resultOutcome } from "./e2e-project-history";

const pageSize = 12;

// Keep the project and its execution in reach even for large suites. Filters
// change the visible rows only. Running a single case always uses its real ID.
export function ProjectRows<T>({
  label,
  rows,
  searchText,
  children,
  initialSearch = "",
  filter,
  filters,
}: {
  label: "test cases" | "results";
  rows: readonly T[];
  searchText: (item: T) => string;
  children: (items: readonly T[]) => ReactNode;
  initialSearch?: string;
  filter?: { label: string; matches: (item: T) => boolean };
  filters?: { key: string; label: string; matches: (item: T) => boolean }[];
}) {
  const [search, setSearch] = useState(initialSearch);
  const [page, setPage] = useState(0);
  const [filtered, setFiltered] = useState(false);
  const [outcome, setOutcome] = useState("");
  const selected = filters?.find((f) => f.key === outcome);
  if (rows.length === 1 || (rows.length <= pageSize && !initialSearch && !search && !selected))
    return children(rows);
  const needle = search.trim().toLocaleLowerCase();
  const matches = rows.filter(
    (item) =>
      (!filtered || !filter || filter.matches(item)) &&
      (!selected || selected.matches(item)) &&
      (!needle || searchText(item).toLocaleLowerCase().includes(needle)),
  );
  const current = Math.min(page, Math.max(0, Math.ceil(matches.length / pageSize) - 1));
  const start = current * pageSize;
  const end = Math.min(start + pageSize, matches.length);
  const clear = () => {
    setPage(0);
    setSearch("");
    setFiltered(false);
    setOutcome("");
  };
  return (
    <section className="grid min-w-0 grid-cols-1 gap-2" aria-label={`Project ${label}`}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 basis-48">
          <Search
            className="pointer-events-none absolute top-2 left-2.5 size-4 text-muted-foreground"
            aria-hidden="true"
          />
          <Input
            type="search"
            className="pl-8"
            placeholder={`Find ${label}`}
            aria-label={`Find ${label}`}
            value={search}
            onChange={(event) => {
              setPage(0);
              setSearch(event.currentTarget.value);
            }}
          />
        </div>
        {filters?.length ? (
          <select
            aria-label="Filter by latest result"
            className="h-8 max-w-full rounded-md border bg-popover px-2 text-xs tabular-nums focus-visible:outline-ring"
            value={selected?.key ?? ""}
            onChange={(event) => {
              setOutcome(event.currentTarget.value);
              setPage(0);
            }}
          >
            <option value="">All latest results</option>
            {filters.map(({ key, label }) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
        ) : null}
        {filter ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            aria-pressed={filtered}
            onClick={() => {
              setFiltered(!filtered);
              setPage(0);
            }}
          >
            {filter.label}
          </Button>
        ) : null}
        <div className="ml-auto flex items-center gap-1">
          <span className="mr-2 text-xs text-muted-foreground tabular-nums" role="status">
            {matches.length ? `${start + 1}–${end} of ${matches.length}` : "0 matches"}
          </span>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label={`Previous ${label}`}
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            <ChevronLeft />
          </Button>
          <Button
            type="button"
            size="icon-sm"
            variant="outline"
            aria-label={`Next ${label}`}
            disabled={end === matches.length}
            onClick={() => setPage(current + 1)}
          >
            <ChevronRight />
          </Button>
        </div>
      </div>
      {label === "test cases" && (needle || selected) ? (
        <p className="text-xs text-muted-foreground">
          Run project still runs all enabled tests. Choose Run on a row to run that case.
        </p>
      ) : null}
      <div
        key={JSON.stringify([current, needle, filtered, selected?.key])}
        className={
          label === "test cases" && matches.length
            ? "max-h-[min(40dvh,17.875rem)] overflow-y-auto rounded-xl border [&>ul]:border-0"
            : "max-h-[min(36dvh,22rem)] overflow-y-auto"
        }
      >
        {matches.length ? (
          children(matches.slice(start, end))
        ) : (
          <div className="flex items-center justify-between gap-2 py-2 text-sm text-muted-foreground">
            No matching {label}.
            <Button variant="ghost" size="sm" onClick={clear}>
              Clear filters
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}

export function ProjectResults({ execution }: { execution: E2EExecution }) {
  const byId = new Map(execution.results?.map((r) => [r.runId, r]));
  const rows = execution.runIds.map((runId, index) => {
    const result = byId.get(runId);
    return {
      runId,
      title: result?.title ?? `Open result ${index + 1}`,
      status: result ? resultOutcome(result, execution) : "incomplete",
      blockedReason: result?.blockedReason,
    };
  });
  const needsAttention = (row: (typeof rows)[number]) => row.status !== "passed";
  const count = rows.filter(needsAttention).length;
  return (
    <ProjectRows
      label="results"
      rows={rows}
      searchText={(row) => [row.title, row.status, row.blockedReason].join(" ")}
      filter={count ? { label: `Needs attention (${count})`, matches: needsAttention } : undefined}
    >
      {(items) => (
        <div className="grid min-w-0 divide-y divide-border border-y">
          {items.map(({ runId, title, status, blockedReason }) => (
            <Link
              key={runId}
              to="/runs/$runId"
              params={{ runId }}
              className="flex min-w-0 items-center gap-2 py-2 text-sm hover:underline focus-visible:outline-ring"
            >
              <span className="grid min-w-0 flex-1 gap-1 wrap-anywhere">
                {title}
                {blockedReason ? (
                  <span className="text-xs text-muted-foreground">Blocked · {blockedReason}</span>
                ) : null}
              </span>
              {rows.length > 1 &&
              (status === "failed" || status === "blocked" || status === "cancelled") ? (
                <StatusPill state={status} />
              ) : status === "flaky" || status === "incomplete" ? (
                <StatusPill state="review" label={status === "flaky" ? "Flaky" : "Incomplete"} />
              ) : null}
              <ArrowUpRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          ))}
        </div>
      )}
    </ProjectRows>
  );
}
