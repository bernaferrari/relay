import type { CSSProperties } from "react";
import {
  Check,
  CircleAlert,
  CircleDashed,
  CirclePause,
  CircleX,
  Clock3,
  Minus,
  OctagonX,
  X,
} from "lucide-react";
import { Mark } from "../cards";
import { dateLabel, runLabel, type ResultSummary } from "../history";
import { duration, statusNames, type FlowStatus } from "../model";
import { percent, type TestRow, type Summary, type Filter } from "./quality";
import type { QualityProps } from "./quality-view";

const glyphs = {
  passed: Check,
  failed: X,
  cancelled: CircleX,
  blocked: OctagonX,
  running: Clock3,
  incomplete: CircleDashed,
  flaky: CircleAlert,
  skipped: CirclePause,
  planned: Minus,
} satisfies Record<FlowStatus, typeof Check>;

export function MatrixRow({
  row,
  filter,
  onReview,
  busy,
  columns,
  selected,
}: {
  row: TestRow;
  filter: Filter;
  onReview: QualityProps["onReview"];
  busy?: boolean;
  columns: Summary["columns"];
  selected: string;
}) {
  const { item, timing } = row;
  const link = row.links[filter];
  const { pass, ms, delta, baseline, samples } = timing;
  const explanation =
    baseline === undefined
      ? "No earlier timed pass"
      : "Median " +
        duration(baseline) +
        " across " +
        samples +
        (samples === 1 ? " earlier pass" : " earlier passes");
  const name = [item.title, item.group, item.target].join(" · ");
  return (
    <li data-slot="quality-row">
      <button
        type="button"
        data-slot="quality-name"
        disabled={busy || !link}
        title={link ? name + " · " + runLabel(link.run, link) : name}
        onClick={() => link && onReview(item, link.run.id)}
      >
        <Mark status={link?.status ?? "planned"} />
        <span>
          <strong>{item.title}</strong>
          <span>
            {item.group} · {link ? statusNames[link.status] : "No result"}
            {row.inconsistent
              ? " · Varies in matching runs"
              : row.links.mixed
                ? " · Mixed history"
                : ""}
          </span>
        </span>
      </button>
      <div data-slot="quality-timeline" role="group" aria-label={"Results for " + name}>
        {columns.map(({ run }) => {
          const result = run.results.get(item.id);
          const recorded = result && result.status !== "planned" ? result : undefined;
          const active = run.id === selected;
          if (!recorded) {
            const label = "No result · " + dateLabel(run);
            return (
              <span
                key={run.id}
                data-inspect={label}
                role="img"
                aria-label={label}
                data-slot="quality-gap"
                data-active={active}
              >
                <Minus size={11} />
              </span>
            );
          }
          const label = runLabel(run, recorded);
          return (
            <button
              key={run.id}
              type="button"
              data-slot="quality-cell"
              data-result={recorded.status}
              data-active={active}
              data-inspect={label}
              aria-label={item.title + " · " + label}
              disabled={busy}
              onClick={() => onReview(item, run.id)}
            >
              <OutcomeMark result={recorded} maximum={timing.maximum} />
            </button>
          );
        })}
      </div>
      <div data-slot="quality-rate">
        <strong>{percent(row.rate)}</strong>
        <span>{row.decided ? row.passed + " of " + row.decided : "No verdict"}</span>
      </div>
      <button
        type="button"
        data-slot="quality-speed"
        data-slow={timing.slow}
        disabled={!pass || busy}
        title={
          pass
            ? runLabel(pass.run, pass) + (ms === undefined ? " · No timing" : " · " + explanation)
            : "No passing result"
        }
        aria-label={
          pass
            ? "Last pass for " +
              item.title +
              " · " +
              runLabel(pass.run, pass) +
              (ms === undefined ? " · No timing" : " · " + explanation)
            : "No passing result"
        }
        onClick={() => pass && onReview(item, pass.run.id)}
      >
        <strong>{duration(ms) || "—"}</strong>
        <span>
          {!pass
            ? "No pass"
            : ms === undefined
              ? "No timing"
              : delta === undefined
                ? "First time"
                : delta === 0
                  ? "No change"
                  : (delta > 0 ? "+" : "−") + duration(Math.abs(delta))}
        </span>
      </button>
    </li>
  );
}

function OutcomeMark({ result, maximum }: { result: ResultSummary; maximum: number }) {
  const Glyph = glyphs[result.status];
  const ms = result.durationMs;
  const measured =
    result.status === "passed" && ms !== undefined && Number.isFinite(ms) && ms >= 0 && maximum > 0;
  return (
    <span>
      {measured && (
        <i style={{ "--quality-bar": Math.max(5, (ms / maximum) * 100) + "%" } as CSSProperties} />
      )}
      <Glyph size={14} strokeWidth={2.3} aria-hidden />
    </span>
  );
}
