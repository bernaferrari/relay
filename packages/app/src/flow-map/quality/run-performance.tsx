import { useState, type CSSProperties } from "react";
import { ArrowUpRight } from "lucide-react";
import { runLabel } from "../history";
import { duration } from "../model";
import type { QualityProps } from "./quality-view";
import type { Outcome, TestRow } from "./quality";
import { percent } from "./quality";

function cohort(r: Outcome) {
  return JSON.stringify([r.run.launchMode, r.build, r.platform, r.initialState]);
}
export function series(results: Outcome[]) {
  const groups = new Map<string, [Outcome, ...Outcome[]]>();
  for (const r of results) {
    const key = cohort(r);
    const group = groups.get(key);
    if (group) group.push(r);
    else groups.set(key, [r]);
  }
  return Array.from(groups, ([key, rows]) => {
    const timed = rows
      .flatMap((r) => (r.status === "passed" && r.durationMs !== undefined ? [r.durationMs] : []))
      .sort((a, b) => a - b);
    const passes = rows.filter((r) => r.status === "passed").length;
    const quantile = (n: number) => timed[Math.ceil(timed.length * n) - 1];
    return { key, rows, passes, p50: quantile(0.5), p95: quantile(0.95) };
  });
}
export function RunPerformance({
  row,
  history,
  selected,
  select,
  onReview,
}: Pick<QualityProps, "history" | "onReview"> & {
  row: TestRow;
  selected?: string;
  select: (id: string) => void;
}) {
  const groups = series(row.results);
  const [hover, highlight] = useState<string>();
  const sample = row.results.find((r) => r.run.id === (hover ?? selected)) ?? row.results[0];
  if (row.results.length < 3 || !sample) return null;
  const current = cohort(sample);
  const recent = row.results.slice(0, 100).reverse();
  const activeBar = recent.find((r) => r.run.id === selected) ?? recent.at(-1);
  const max = Math.max(...recent.map((r) => r.durationMs ?? 0), 1);
  return (
    <section data-slot="quality-performance" aria-label="Test duration history">
      <div>
        <strong>{row.item.title}</strong>
        <span>{runLabel(sample.run, sample)}</span>
        <button
          type="button"
          disabled={history.busy}
          onClick={() => onReview(row.item, sample.run.id)}
        >
          Open run <ArrowUpRight size={14} />
        </button>
      </div>
      <div
        data-slot="quality-bars"
        role="toolbar"
        aria-label="Attempts by duration. Use the left and right arrow keys to select an attempt."
        onMouseLeave={() => highlight(undefined)}
        onBlur={() => highlight(undefined)}
      >
        {recent.map((r, index) => (
          <button
            type="button"
            key={r.run.id}
            data-result={r.status}
            title={runLabel(r.run, r)}
            aria-label={runLabel(r.run, r)}
            aria-pressed={r.run.id === selected}
            tabIndex={r === activeBar ? 0 : -1}
            onKeyDown={(event) => {
              if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
              let next: number;
              switch (event.key) {
                case "ArrowLeft":
                  next = index - 1;
                  break;
                case "ArrowRight":
                  next = index + 1;
                  break;
                case "Home":
                  next = 0;
                  break;
                case "End":
                  next = recent.length - 1;
                  break;
                default:
                  return;
              }
              event.preventDefault();
              event.stopPropagation();
              const target = recent[next];
              if (!target) return;
              const bar = event.currentTarget.parentElement?.children[next];
              if (bar instanceof HTMLButtonElement) bar.focus({ preventScroll: true });
              select(target.run.id);
            }}
            data-highlight={sample === r}
            onMouseEnter={() => highlight(r.run.id)}
            onFocus={() => highlight(r.run.id)}
            onClick={() => {
              highlight(undefined);
              select(r.run.id);
            }}
          >
            <span
              style={
                {
                  "--quality-height": Math.max(4, ((r.durationMs ?? 0) / max) * 100) + "%",
                } as CSSProperties
              }
            />
          </button>
        ))}
      </div>
      <div data-slot="quality-axis">
        <span>{row.results.length > 100 ? "Last 100 attempts" : "Oldest"}</span>
        <span>Duration · {duration(max)} peak</span>
        <span>Latest</span>
      </div>
      {groups.slice(0, 12).map((g) => {
        const r = g.rows[0];
        return (
          <button
            key={g.key}
            type="button"
            data-slot="quality-cohort"
            aria-pressed={current === g.key}
            onClick={() => {
              highlight(undefined);
              select(r.run.id);
            }}
          >
            <span>
              {r.build ?? "Unknown build"} · {r.platform ?? "System unknown"} ·{" "}
              {r.run.launchMode ?? "Mode unknown"}
              <small>
                {r.initialState
                  ? "Starting layout " + r.initialState.slice(0, 8)
                  : "Starting layout unknown"}
              </small>
            </span>
            <span>
              {percent(g.passes / g.rows.length)}
              <small>
                {g.passes} of {g.rows.length} passed
              </small>
            </span>
            <span>
              {duration(g.p50) || "—"}
              <small>Median</small>
            </span>
            <span>
              {duration(g.p95) || "—"}
              <small>95th percentile</small>
            </span>
          </button>
        );
      })}
      {groups.length > 12 && <p>Showing the 12 most recent groups.</p>}
      <p>
        Passing times are grouped by recorded conditions.{" "}
        {groups.length > 1
          ? "These attempts include different setups. Compare timings within a group."
          : "Select a bar to inspect an attempt."}
      </p>
    </section>
  );
}
