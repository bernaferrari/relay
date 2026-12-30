import { useMemo, useState, type CSSProperties } from "react";
import {
  ArrowDownWideNarrow,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Search,
  X,
} from "lucide-react";
import { Mark } from "../cards";
import { dateLabel, runLabel, type History } from "../history";
import { duration, type FlowCase, statusNames } from "../model";
import {
  percent,
  selectRows,
  summarizeQuality,
  type Filter,
  type Order,
  type Summary,
} from "./quality";
import { RunPerformance } from "./run-performance";
import { RunAssessment } from "./run-assessment";
import { MatrixRow } from "./matrix-row";
import "./globals.css";

export interface QualityProps {
  cases: FlowCase[];
  history: History;
  onReview: (item: FlowCase, runId: string) => void;
}

const pageSize = 30;
const columnCount = 8;

function Distribution({ data }: { data: Summary }) {
  const segments = [
    { n: data.passed, label: "passed", status: "passed" },
    { n: data.failed, label: "failed", status: "failed" },
    { n: data.flaky, label: "passed on retry", status: "flaky" },
  ];
  return (
    <div data-slot="quality-distribution">
      <div>
        <strong>{percent(data.rate)}</strong>
        <span>Clean pass rate</span>
      </div>
      <div>
        <div data-slot="quality-meter" aria-hidden="true">
          {segments
            .filter((s) => s.n > 0)
            .map((s) => (
              <span
                key={s.status}
                data-result={s.status}
                style={{ "--quality-grow": s.n } as CSSProperties}
              />
            ))}
        </div>
        <div data-slot="quality-legend">
          {segments.map((s) => (
            <span key={s.status} data-result={s.status}>
              {s.n} {s.label}
            </span>
          ))}
        </div>
      </div>
      <p>
        {data.decided
          ? "Across " + data.decided + (data.decided === 1 ? " verdict" : " verdicts")
          : "No verdicts yet"}
        {" · "}
        {data.unfinished} unfinished
        {!!data.skipped && " · " + data.skipped + " skipped"}
        {!!data.running && " · " + data.running + " running"}
      </p>
    </div>
  );
}

function RunSummary({ column, latest }: { column: Summary["columns"][number]; latest: boolean }) {
  const { run, total } = column;
  const breakdown = [
    [column.passed, "passed"],
    [column.failed, "failed"],
    [column.flaky, "passed on retry"],
    [column.unfinished, "unfinished"],
    [column.skipped, "skipped"],
    [column.running, "running"],
  ]
    .filter(([count]) => count)
    .map(([count, label]) => count + " " + label);
  return (
    <div data-slot="quality-focus" aria-live="polite">
      <span>
        {latest ? "Latest run" : "Selected run"} · {dateLabel(run)}
      </span>
      <div>
        <Mark status={run.status} />
        <strong>{statusNames[run.status]}</strong>
        {duration(run.durationMs)}
      </div>
      <p>{total ? breakdown.join(" · ") : "No results for these tests"}</p>
    </div>
  );
}

export function QualityView({ cases, history, onReview }: QualityProps) {
  const [range, setRange] = useState(history.benchmark ? 0 : 25);
  const [filter, setFilter] = useState<Filter>("all");
  const [order, setOrder] = useState<Order>("attention");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [selected, select] = useState(history.current);
  const [scope, setScope] = useState("routine");
  const [build, setBuild] = useState("");
  const modes = useMemo(
    () => new Set(history.runs.map((r) => r.launchMode ?? "unrecorded")),
    [history.runs],
  );
  const builds = useMemo(
    () =>
      Array.from(
        new Set(
          history.runs.flatMap((r) =>
            Array.from(r.results.values()).flatMap((v) => (v.build ? [v.build] : [])),
          ),
        ),
      ),
    [history.runs],
  );
  const scoped = useMemo(
    () =>
      history.runs
        .filter(
          (r) =>
            scope === "all" ||
            (scope === "routine"
              ? r.launchMode !== "trace"
              : (r.launchMode ?? "unrecorded") === scope),
        )
        .flatMap((r) => {
          if (!build) return [r];
          const results = new Map([...r.results].filter(([, v]) => v.build === build));
          return results.size ? [{ ...r, results }] : [];
        }),
    [history.runs, scope, build],
  );
  const available = scoped.length;
  const limit = Math.min(range || available, available);
  const data = useMemo(() => {
    const runs = [...scoped].sort((a, b) => b.startedAt - a.startedAt).slice(0, limit);
    return summarizeQuality(cases, runs);
  }, [cases, scoped, limit]);
  const index = Math.max(
    0,
    data.columns.findIndex((c) => c.run.id === selected),
  );
  const offset = Math.floor(index / columnCount) * columnCount;
  const columns = data.columns.slice(offset, offset + columnCount).reverse();
  const focus = data.columns[index];
  const results = useMemo(
    () => selectRows(data.rows, filter, order, query),
    [data, filter, order, query],
  );
  const current = Math.min(page, Math.max(0, Math.ceil(results.length / pageSize) - 1));
  const start = current * pageSize;
  const updateQuery = (value: string) => {
    setQuery(value);
    setPage(0);
  };
  const older = data.columns[offset + columnCount];
  const newer = data.columns[offset - 1];
  const sizes = [10, 25, 50].filter((n) => n < available);
  const activeRange = range < available ? range : 0;
  return (
    <section data-slot="quality-view" aria-label="Test reliability">
      <div data-slot="quality-sheet">
        <header data-slot="quality-heading">
          <h2>{history.benchmark ? "Desktop benchmark" : "Test reliability"}</h2>
          <div data-slot="quality-scopes">
            {(modes.size > 1 || modes.has("trace")) && (
              <label>
                <select
                  value={scope}
                  aria-label="Execution mode"
                  onChange={(e) => {
                    setScope(e.currentTarget.value);
                    setFilter("all");
                    setPage(0);
                  }}
                >
                  <option value="routine">Routine runs</option>
                  <option value="all">All modes</option>
                  {Array.from(modes).map((mode) => (
                    <option value={mode} key={mode}>
                      {
                        {
                          standard: "Standard",
                          background: "Background",
                          screenshots: "Screenshots",
                          trace: "Diagnostic recordings",
                          unrecorded: "Mode unknown",
                        }[mode]
                      }
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </label>
            )}
            {!!builds.length && (
              <label>
                <select
                  value={build}
                  aria-label="App build"
                  onChange={(e) => {
                    setBuild(e.currentTarget.value);
                    setFilter("all");
                    setPage(0);
                  }}
                >
                  <option value="">All builds</option>
                  {builds.map((b) => (
                    <option value={b} key={b}>
                      {b}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} />
              </label>
            )}
            {sizes.length ? (
              <label>
                <select
                  aria-label="Runs to analyze"
                  value={activeRange}
                  onChange={(e) => {
                    setRange(Number(e.currentTarget.value));
                    setPage(0);
                    setFilter("all");
                  }}
                >
                  {sizes.map((n) => (
                    <option key={n} value={n}>
                      Last {n} runs
                    </option>
                  ))}
                  <option value={0}>
                    {available === 1 ? "1 run" : "All " + available + " runs"}
                  </option>
                </select>
                <ChevronDown size={14} />
              </label>
            ) : (
              <span>
                {available} {available === 1 ? "run" : "runs"}
              </span>
            )}
          </div>
        </header>
        <div data-slot="quality-summary">
          <Distribution data={data} />
          {focus && <RunSummary column={focus} latest={!index} />}
        </div>
        {focus && (
          <RunAssessment
            key={focus.run.id}
            cases={cases}
            history={history}
            data={data}
            focus={focus}
            onReview={onReview}
          />
        )}
        {data.rows.length === 1 && data.rows[0] && (
          <RunPerformance
            history={history}
            row={data.rows[0]}
            selected={focus?.run.id}
            select={select}
            onReview={onReview}
          />
        )}
        {cases.length > 1 && (
          <div data-slot="quality-tools">
            <div role="group" aria-label="Filter by result">
              {data.sizes
                .filter((s) => s.key === "all" || s.count > 0 || filter === s.key)
                .map(({ key, label, count }) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={key === filter}
                    onClick={() => {
                      setFilter(key);
                      setPage(0);
                    }}
                  >
                    {label} <span>{count}</span>
                  </button>
                ))}
            </div>
            <div>
              <label data-slot="quality-search">
                <Search size={15} />
                <input
                  type="text"
                  value={query}
                  aria-label="Find tests in quality"
                  placeholder="Find a test"
                  onChange={(e) => updateQuery(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" && query) {
                      e.stopPropagation();
                      e.preventDefault();
                      updateQuery("");
                    }
                  }}
                />
                {query && (
                  <button
                    type="button"
                    aria-label="Clear test search"
                    onClick={() => updateQuery("")}
                  >
                    <X size={14} />
                  </button>
                )}
              </label>
              <label data-slot="quality-sort">
                <ArrowDownWideNarrow size={15} />
                <select
                  aria-label="Sort tests"
                  value={order}
                  onChange={(e) => {
                    setOrder(e.currentTarget.value as Order);
                    setPage(0);
                  }}
                >
                  <option value="attention">Priority</option>
                  <option value="slow">Slowest pass</option>
                  <option value="rate">Lowest rate</option>
                  <option value="name">Test name</option>
                </select>
                <ChevronDown size={14} />
              </label>
            </div>
          </div>
        )}
        {results.length > 0 && focus ? (
          <>
            <div data-slot="quality-columns">
              <span>
                {filter === "all" || filter === "none"
                  ? "Test · latest result"
                  : "Test · last match"}
              </span>
              <div data-slot="quality-run-keys">
                <button
                  type="button"
                  aria-label="Show older runs"
                  disabled={!older}
                  onClick={() => older && select(older.run.id)}
                >
                  <ChevronLeft size={15} />
                </button>
                {columns.map(({ run }, i) => {
                  const n = limit - offset - columns.length + i + 1;
                  return (
                    <button
                      type="button"
                      key={run.id}
                      data-slot="quality-key"
                      data-inspect={runLabel(run)}
                      aria-label={"Inspect run " + n + " · " + runLabel(run)}
                      aria-pressed={run.id === focus.run.id}
                      onClick={() => select(run.id)}
                    >
                      {n}
                    </button>
                  );
                })}
                <button
                  type="button"
                  aria-label="Show newer runs"
                  disabled={!newer}
                  onClick={() => newer && select(newer.run.id)}
                >
                  <ChevronRight size={15} />
                </button>
              </div>
              <span>Clean pass</span>
              <span>Last pass</span>
            </div>
            <ol data-slot="quality-rows">
              {results.slice(start, start + pageSize).map((row) => (
                <MatrixRow
                  key={row.item.id}
                  row={row}
                  columns={columns}
                  filter={filter}
                  selected={focus.run.id}
                  onReview={onReview}
                  busy={history.busy}
                />
              ))}
            </ol>
            {results.length > pageSize && (
              <div data-slot="quality-pages">
                <button
                  type="button"
                  aria-label="Previous tests"
                  disabled={!start}
                  onClick={() => setPage(current - 1)}
                >
                  <ChevronLeft size={16} />
                </button>
                {start + 1}–{Math.min(results.length, start + pageSize)} of {results.length}
                <button
                  type="button"
                  aria-label="Next tests"
                  disabled={start + pageSize >= results.length}
                  onClick={() => setPage(current + 1)}
                >
                  <ChevronRight size={16} />
                </button>
              </div>
            )}
          </>
        ) : (
          <div data-slot="quality-empty">
            {available && cases.length ? "No matching tests" : "No run history for these tests"}
            {(query || filter !== "all") && (
              <button
                type="button"
                onClick={() => {
                  updateQuery("");
                  setFilter("all");
                }}
              >
                Clear filters
              </button>
            )}
          </div>
        )}
        <footer data-slot="quality-notes">
          <p>
            Select a run number to inspect it or a result to open its steps. A dash means there is
            no saved result.
          </p>
          <details>
            <summary>How results are counted</summary>
            <p>
              Clean pass rate is passes divided by passes, failures and flaky results for these
              tests. A mixed history includes passes and failures in separate runs. Matching runs
              share an app build, system, starting layout and execution mode. Passed on retry comes
              from the runner. Diagnostic recordings are excluded by default. Blocked, cancelled and
              incomplete results count as unfinished. Skipped and running tests are separate.
            </p>
            <p>
              Bars compare passing times within a test. Last pass compares its duration with the
              median of earlier timed passes with matching recorded settings in this range. Missing
              build and state information cannot establish identical conditions. Slower passes take
              at least 20% and 500 ms longer, with at least two earlier times. Environment and
              capture settings can affect timings.
            </p>
          </details>
        </footer>
      </div>
    </section>
  );
}
