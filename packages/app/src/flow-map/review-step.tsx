import {
  ArrowRight,
  ArrowUpRight,
  CheckCheck,
  CircleDot,
  Image as ImageIcon,
  Timer,
} from "lucide-react";
import { type CSSProperties, type ReactNode } from "react";
import { Mark } from "./cards";
import { ReviewImages } from "./compare/compare-frames";
import { compareTime, dateLabel, type MapRun } from "./history";
import { duration, statusNames, type FlowStep } from "./model";

export function Meter({
  ms,
  scale,
  baseline = false,
}: {
  ms?: number;
  scale: number;
  baseline?: boolean;
}) {
  return (
    <span aria-hidden="true" data-slot="review-track" data-baseline={baseline}>
      {ms !== undefined && (
        <i
          style={
            { "--ratio": Math.min(100, (ms / Math.max(1, scale)) * 100) + "%" } as CSSProperties
          }
        />
      )}
    </span>
  );
}

function Actions({ step, previous }: { step: FlowStep; previous?: FlowStep }) {
  const rows = step.actions ?? [];
  const baseline = previous?.actions ?? [];
  let common = 0;
  while (
    common < Math.min(rows.length, baseline.length) &&
    rows[common]?.label === baseline[common]?.label
  )
    common++;
  const max = Math.max(
    1,
    ...rows.map((a) => a.durationMs ?? 0),
    ...baseline.slice(0, common).map((a) => a.durationMs ?? 0),
  );
  if (!rows.length) return null;
  return (
    <section data-slot="review-actions">
      <h3>
        <CheckCheck size={16} />
        Actions and checks <span>{rows.length}</span>
      </h3>
      <ol>
        {rows.map((action, i) => (
          <li key={i} data-result={action.status}>
            <Mark status={action.status} />
            <span>
              {action.label}
              {i < common && baseline[i]?.durationMs !== undefined && (
                <small>Baseline {duration(baseline[i]?.durationMs)}</small>
              )}
            </span>
            <span data-slot="action-bars">
              <Meter scale={max} ms={action.durationMs} />
              {i < common && <Meter scale={max} ms={baseline[i]?.durationMs} baseline />}
            </span>
            <span>{duration(action.durationMs) || statusNames[action.status]}</span>
          </li>
        ))}
      </ol>
      {step.actionsTruncated && (
        <p data-slot="review-note">Action list shortened. Open the full run to see all actions.</p>
      )}
    </section>
  );
}

export function ReviewStep({
  step,
  previous,
  diagnostics,
  comparable,
  index,
  total,
  run,
  baseline,
  onMap,
}: {
  step: FlowStep;
  previous?: FlowStep;
  diagnostics: ReactNode;
  comparable: boolean;
  index: number;
  total: number;
  run: MapRun;
  baseline?: MapRun;
  onMap: () => void;
}) {
  const timed = step.durationMs !== undefined;
  const delta = comparable && compareTime(step.durationMs, previous?.durationMs);
  const frames = !!step.frame || !!previous?.frame;
  const failure = step.actions?.find((action) => action.status === "failed");
  return (
    <article data-slot="review-step" data-result={step.status}>
      <div data-slot="review-label">
        <span>
          Step {index + 1} of {total}
        </span>
        <button type="button" onClick={onMap}>
          Show on map <ArrowUpRight size={14} />
        </button>
      </div>
      <h2>{step.label}</h2>
      <div data-slot="review-meta">
        <span>
          <Mark status={step.status} />
          {statusNames[step.status]}
        </span>
        {timed && (
          <span>
            <Timer size={15} />
            {duration(step.durationMs)}
          </span>
        )}
        {delta && <span>{delta}</span>}
      </div>
      {step.from && step.to && (
        <div data-slot="review-states">
          <CircleDot size={14} />
          {step.from}
          <ArrowRight size={16} />
          {step.to}
        </div>
      )}
      {step.check && (
        <p>
          <b>Expected</b> {step.check}
        </p>
      )}
      {failure && (
        <div data-slot="review-failed-action">
          <Mark status="failed" />
          <div>
            <b>Failed action</b>
            <span>{failure.label}</span>
          </div>
          {failure.durationMs !== undefined && <small>{duration(failure.durationMs)}</small>}
        </div>
      )}
      {diagnostics}
      {frames && (
        <ReviewImages
          key={JSON.stringify([run.id, baseline?.id, index])}
          title={step.label}
          selected={step.frame ? { source: step.frame, date: dateLabel(run) } : undefined}
          baseline={
            baseline && previous?.frame
              ? { source: previous.frame, date: dateLabel(baseline) }
              : undefined
          }
        />
      )}
      {baseline && !previous && (
        <p data-slot="review-note">
          The paths differ at or before this step. Comparison stops at the last matching step.
        </p>
      )}
      {previous && comparable && (
        <div data-slot="review-comparison">
          <span>
            Selected <b>{duration(step.durationMs) || statusNames[step.status]}</b>
          </span>
          <span>
            Baseline <b>{duration(previous.durationMs) || statusNames[previous.status]}</b>
          </span>
          <span data-slot="review-compare-bars">
            <Meter
              scale={Math.max(step.durationMs ?? 0, previous.durationMs ?? 0)}
              ms={step.durationMs}
            />
            <Meter
              scale={Math.max(step.durationMs ?? 0, previous.durationMs ?? 0)}
              ms={previous.durationMs}
              baseline
            />
          </span>
        </div>
      )}
      <Actions step={step} previous={comparable ? previous : undefined} />
      {frames && <p data-slot="review-note">Step times include capture overhead.</p>}
      {!step.frame && (
        <p data-slot="review-note">
          <ImageIcon size={14} />
          {step.status === "planned"
            ? "This step wasn’t reached."
            : "No screenshot was retained for this step."}
        </p>
      )}
    </article>
  );
}
