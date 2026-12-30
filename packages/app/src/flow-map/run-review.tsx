import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ArrowLeft,
  ArrowLeftRight,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  GitFork,
  History as Clock,
  LoaderCircle,
  Search,
  X,
} from "lucide-react";
import { Mark } from "./cards";
import {
  compareTime,
  contextDifferences,
  dateLabel,
  focusStep,
  previousSuccess,
  runLabel,
  runMode,
  sharedPrefix,
  type History,
  type ReviewTarget,
  type MapRun,
} from "./history";
import { groupCases, duration, statusNames, type FlowCase } from "./model";
import { ReviewStep, Meter } from "./review-step";
import { StepReplay } from "./replay/step-replay";
import { DesktopDiagnostics } from "./desktop-diagnostics";
import { RunStrip } from "./run-strip";
import { Frame } from "./frames";

type Props = {
  cases: FlowCase[];
  history: History;
  target: ReviewTarget;
  onSelect: (target: ReviewTarget) => void;
  onMap: (target: ReviewTarget) => void;
  rail: boolean;
  hide: () => void;
  caseActions?: (item: FlowCase) => ReactNode;
};

function useDetail(read: History["read"], run?: string) {
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<{ run: string; items?: FlowCase[]; error?: boolean }>();
  useEffect(() => {
    if (!run) return;
    let closed = false;
    setState(undefined);
    read(run).then(
      (items) => {
        if (!closed) setState({ run, items });
      },
      () => {
        if (!closed) setState({ run, error: true });
      },
    );
    return () => {
      closed = true;
    };
  }, [read, run, attempt]);
  return { data: state?.run === run ? state : undefined, retry: () => setAttempt((a) => a + 1) };
}

function TestHistory({ cases, history, target, onSelect, hide }: Props) {
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(60);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const selected = list.current?.querySelector<HTMLElement>('button[aria-pressed="true"]');
    selected?.scrollIntoView?.({ block: "nearest" });
  }, [target.caseId]);
  const records = useMemo(() => {
    const index = new Map<string, MapRun[]>();
    for (const run of history.runs) {
      for (const id of run.results.keys()) {
        const list = index.get(id) ?? [];
        list.push(run);
        index.set(id, list);
      }
    }
    return index;
  }, [history.runs]);
  const filtered = [
    ...groupCases(
      cases.filter(
        (c) =>
          records.has(c.id) &&
          (c.group + " " + c.title + " " + c.target)
            .toLowerCase()
            .includes(query.trim().toLowerCase()),
      ),
    ).values(),
  ].flat();
  return (
    <aside data-slot="flow-panel" aria-label="Tests with run history">
      <div data-slot="flow-panel-head">
        <div data-slot="flow-heading">
          <h2>Run history</h2>
          <span>{history.runs.length}</span>
          <button
            type="button"
            aria-label="Close history panel"
            data-slot="flow-mobile"
            onClick={hide}
          >
            <X />
          </button>
        </div>
        <div data-slot="flow-search">
          <Search size={15} />
          <input
            type="search"
            aria-label="Search run history"
            placeholder="Find a test"
            value={query}
            onChange={(e) => {
              setQuery(e.currentTarget.value);
              setLimit(60);
            }}
          />
        </div>
      </div>
      <div ref={list} data-flow-scroll="" data-slot="review-tests">
        {!filtered.length && <p>No matching tests</p>}
        {filtered.slice(0, limit).map((test, i) => {
          const runs = records.get(test.id);
          const newest = runs?.[0];
          if (!runs || !newest) return null;
          const chosen = runs.find((r) => r.id === target.runId) ?? newest;
          const selected = target.caseId === test.id;
          return (
            <div key={test.id}>
              {filtered[i - 1]?.group !== test.group && <h3>{test.group}</h3>}
              <button
                type="button"
                aria-pressed={selected}
                onClick={() => {
                  onSelect({ caseId: test.id, runId: chosen.id });
                }}
              >
                <span>
                  <Mark status={(selected ? chosen : newest).results.get(test.id)!.status} />
                  {test.title}
                </span>
                <span data-slot="review-spark">
                  {runs
                    .slice(0, 12)
                    .reverse()
                    .map((r) => (
                      <i
                        key={r.id}
                        title={runLabel(r, r.results.get(test.id))}
                        data-result={r.results.get(test.id)!.status}
                        data-selected={selected && target.runId === r.id}
                      />
                    ))}
                  <small>
                    {runs.length} {runs.length === 1 ? "run" : "runs"}
                  </small>
                </span>
              </button>
            </div>
          );
        })}
        {limit < filtered.length && (
          <button type="button" onClick={() => setLimit(limit + 60)}>
            Show more tests
          </button>
        )}
      </div>
      <footer data-slot="flow-footer">Latest result on the right</footer>
    </aside>
  );
}

function Timeline({
  item,
  other,
  index,
  change,
  common,
}: {
  item: FlowCase;
  other?: FlowCase;
  index: number;
  change: (step: number) => void;
  common: number;
}) {
  const timeline = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = timeline.current;
    const selected = el?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!el || !selected) return;
    if (
      selected.offsetTop < el.scrollTop ||
      selected.offsetTop + selected.offsetHeight > el.scrollTop + el.clientHeight
    )
      el.scrollTop = Math.max(0, selected.offsetTop - 40);
  }, [item, index]);
  const max = Math.max(
    ...item.steps.map((s) => s.durationMs ?? 0),
    ...(other?.steps.slice(0, common).map((s) => s.durationMs ?? 0) ?? []),
    1,
  );
  return (
    <div data-slot="review-timeline">
      <header>
        <h3>
          Steps <span>{item.steps.length}</span>
        </h3>
        <button
          type="button"
          aria-label="Previous step"
          disabled={index <= 0}
          onClick={() => change(index - 1)}
        >
          <ChevronLeft />
        </button>
        <button
          type="button"
          aria-label="Next step"
          disabled={index >= item.steps.length - 1}
          onClick={() => change(index + 1)}
        >
          <ChevronRight />
        </button>
      </header>
      <div ref={timeline} data-flow-scroll="" data-slot="review-step-list">
        {item.steps.map((step, i) => (
          <button
            type="button"
            data-result={step.status}
            key={i}
            onClick={() => change(i)}
            aria-pressed={index === i}
          >
            <Mark status={step.status} />
            {step.frame && (
              <Frame key={step.frame} source={step.frame} label={"Step " + (i + 1)} compact />
            )}
            <span>
              <span>{step.label}</span>
              <Meter scale={max} ms={step.durationMs} />
              {other && i < common && (
                <Meter baseline scale={max} ms={other.steps[i]?.durationMs} />
              )}
            </span>
            <small>{duration(step.durationMs) || statusNames[step.status]}</small>
          </button>
        ))}
      </div>
    </div>
  );
}

export function RunReview(props: Props) {
  const { cases, history, target, onSelect, onMap, rail, hide, caseActions } = props;
  const [compare, setCompare] = useState<{ id: string; source: string }>();
  const run = history.runs.find((r) => r.id === target.runId);
  const alternatives = history.runs.filter(
    (r) => r.id !== target.runId && r.results.has(target.caseId),
  );
  const source = JSON.stringify([target.runId, target.caseId]);
  const baseline =
    compare?.source === source
      ? alternatives.find((r) => r.id === compare.id)
      : previousSuccess(history.runs, target);
  const current = useDetail(history.read, run?.id);
  const earlier = useDetail(history.read, baseline?.id);
  const item = current.data?.items?.find((t) => t.id === target.caseId);
  const other = earlier.data?.items?.find((t) => t.id === target.caseId);
  const index = item ? focusStep(item, target.step) : 0;
  const step = item?.steps[index];
  const common = item ? sharedPrefix(item, other) : 0;
  const test = cases.find((c) => c.id === target.caseId);
  const differences = run && baseline ? contextDifferences(run, baseline, target.caseId) : [];
  const delta =
    item?.status === "passed" &&
    other?.status === "passed" &&
    !differences.length &&
    common === item.steps.length &&
    common === other.steps.length
      ? compareTime(item.durationMs, other.durationMs)
      : undefined;
  const swap = () => {
    if (!run || !baseline || !other) return;
    setCompare({ source: JSON.stringify([baseline.id, target.caseId]), id: run.id });
    onSelect({
      caseId: target.caseId,
      runId: baseline.id,
      step: index < common ? index : undefined,
    });
  };
  const go = (i: number) => {
    if (item?.steps[i]) onSelect({ ...target, step: i });
  };
  const range = history.runs.filter((r) => r.results.has(target.caseId));
  const timelineRuns = range.map((entry) => {
    const detail = entry.id === run?.id ? item : entry.id === baseline?.id ? other : undefined;
    if (!detail?.durationMs) return entry;
    return { ...entry, results: new Map(entry.results).set(detail.id, detail) };
  });
  const prior = range.findIndex((r) => r.id === target.runId);
  const previous = prior < 0 ? undefined : range[prior + 1];
  const next = range[prior - 1];
  const lastFailure = range.find((r) => r.results.get(target.caseId)?.status === "failed");
  return (
    <div data-slot="flow-body">
      {rail && (
        <>
          <button
            type="button"
            data-slot="flow-scrim"
            aria-label="Return to results"
            onClick={hide}
          />
          <TestHistory {...props} />
        </>
      )}
      <main
        data-slot="run-review"
        aria-label="Run comparison"
        onKeyDown={(e) => {
          if (
            e.altKey ||
            e.metaKey ||
            e.ctrlKey ||
            e.target instanceof HTMLVideoElement ||
            e.target instanceof HTMLSelectElement ||
            e.target instanceof HTMLInputElement ||
            (e.target instanceof Element && e.target.closest("dialog"))
          )
            return;
          if (e.target instanceof Element && e.target.closest('[data-slot="run-point"]')) {
            const destination =
              e.key === "ArrowLeft"
                ? previous
                : e.key === "ArrowRight"
                  ? next
                  : e.key === "Home"
                    ? range.at(-1)
                    : e.key === "End"
                      ? range[0]
                      : undefined;
            if (destination) {
              e.preventDefault();
              const panel = e.currentTarget;
              onSelect({ caseId: target.caseId, runId: destination.id });
              requestAnimationFrame(() =>
                panel
                  .querySelector<HTMLElement>('[data-slot="run-point"][aria-pressed="true"]')
                  ?.focus({ preventScroll: true }),
              );
            }
            return;
          }
          if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
            e.preventDefault();
            go(index + (e.key === "ArrowRight" ? 1 : -1));
          }
        }}
      >
        <div data-slot="review-heading">
          <div>
            <span data-slot="review-label">
              {test?.group} · {test?.target}
              {run && runMode(run) && " · " + runMode(run)}
            </span>
            <h2>{test?.title}</h2>
            {item && (
              <div data-slot="review-meta" aria-live="polite" aria-atomic="true">
                <span>
                  <Mark status={item.status} />
                  {statusNames[item.status]}
                </span>
                {item.durationMs !== undefined && <span>{duration(item.durationMs)}</span>}
                {delta && (
                  <span title={delta + " than baseline"}>
                    {delta}
                    <span data-slot="review-delta-baseline"> than baseline</span>
                  </span>
                )}
                {lastFailure && lastFailure.id !== run?.id && (
                  <button
                    type="button"
                    data-slot="review-failure"
                    title={"Inspect the most recent failure · " + dateLabel(lastFailure)}
                    onClick={() => onSelect({ caseId: target.caseId, runId: lastFailure.id })}
                  >
                    <Clock size={14} /> Last failure
                  </button>
                )}
              </div>
            )}
          </div>
          {item && caseActions && <div data-slot="flow-case-actions">{caseActions(item)}</div>}
        </div>
        <RunStrip
          runs={timelineRuns}
          current={target.runId}
          caseId={target.caseId}
          select={(id) => onSelect({ caseId: target.caseId, runId: id })}
        />
        {run?.status === "incomplete" && (
          <p data-slot="history-warning">
            This execution is incomplete. Results cover only the steps that ran.
          </p>
        )}
        <div data-slot="review-controls">
          <button
            type="button"
            aria-label="Previous run"
            title="Previous run"
            disabled={!previous}
            onClick={() => previous && onSelect({ caseId: target.caseId, runId: previous.id })}
          >
            <ArrowLeft size={15} />
          </button>
          <span>
            <Clock size={15} />
            Run {range.length - prior} of {range.length}
          </span>
          <button
            type="button"
            aria-label="Next run"
            title="Next run"
            disabled={!next}
            onClick={() => next && onSelect({ caseId: target.caseId, runId: next.id })}
          >
            <ArrowRight size={15} />
          </button>
          {item && run && (
            <StepReplay
              key={source}
              item={item}
              onInspect={go}
              date={dateLabel(run)}
              index={index}
            />
          )}
          {alternatives.length > 0 && (
            <div data-slot="review-baseline">
              <label>
                Compare with
                <select
                  aria-label="Comparison baseline"
                  value={baseline?.id ?? ""}
                  title={baseline && runLabel(baseline, baseline.results.get(target.caseId))}
                  onChange={(e) => setCompare({ source, id: e.currentTarget.value })}
                >
                  <option value="">No baseline</option>
                  {alternatives.map((r) => (
                    <option key={r.id} value={r.id}>
                      {statusNames[r.results.get(target.caseId)!.status]} · {dateLabel(r)}
                      {r.launchMode === "trace"
                        ? " · Trace"
                        : r.launchMode === "screenshots"
                          ? " · Images"
                          : runMode(r) && " · " + runMode(r)}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                aria-label="Swap selected run and baseline"
                title="Swap selected run and baseline"
                disabled={!other || !item}
                onClick={swap}
              >
                <ArrowLeftRight size={16} />
              </button>
            </div>
          )}
        </div>
        {differences.length > 0 && (
          <p data-slot="history-warning">
            Different {differences.join(", ")}. Compare the evidence with these differences in mind.
          </p>
        )}
        {earlier.data?.error && (
          <p role="alert">
            Baseline unavailable.{" "}
            <button type="button" onClick={earlier.retry}>
              Retry
            </button>
          </p>
        )}
        {run && item && step ? (
          <div data-slot="review-details">
            <Timeline
              item={item}
              other={other}
              index={index}
              change={go}
              common={differences.length ? 0 : common}
            />
            <div data-flow-scroll="" data-slot="review-inspect" key={source}>
              <ReviewStep
                diagnostics={
                  <DesktopDiagnostics history={history} item={item} run={run} step={step} />
                }
                comparable={!differences.length}
                step={step}
                index={index}
                total={item.steps.length}
                run={run}
                baseline={other ? baseline : undefined}
                previous={index < common ? other?.steps[index] : undefined}
                onMap={() => onMap({ ...target, step: index })}
              />
            </div>
          </div>
        ) : (
          <div data-slot="flow-empty">
            {current.data?.error ? (
              <>
                <p role="alert">Run details unavailable.</p>
                <button type="button" onClick={current.retry}>
                  Retry
                </button>
              </>
            ) : !run || current.data ? (
              <>
                {run && item && <DesktopDiagnostics history={history} item={item} run={run} />}
                <GitFork />
                <p>No recorded steps for this result.</p>
              </>
            ) : (
              <>
                <LoaderCircle />
                <span role="status">Loading run…</span>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
