import { useEffect, useRef, useState } from "react";
import type { DesktopObservation } from "@relay/protocol";
import { CircleAlert, Video } from "lucide-react";
import { duration, type FlowCase, type FlowStep } from "./model";
import type { History, MapRun } from "./history";
import { findings } from "./findings";

export function traceWindow(t: DesktopObservation, step?: FlowStep) {
  if (!step?.startedAt || step.durationMs === undefined) return;
  const from = step.startedAt;
  const to = from + step.durationMs;
  if (to < t.startedAt || from > t.endedAt) return;
  const samples = t.samples.filter((s) => s.at >= from && s.at <= to);
  const states = t.states.filter((s) => s.at >= from && s.at <= to);
  const offset =
    t.video && t.video.endedAt > from && t.video.startedAt <= to
      ? Math.max(0, (from - t.video.startedAt) / 1000)
      : undefined;
  const delay =
    t.video && offset === 0 && t.video.startedAt > from ? t.video.startedAt - from : undefined;
  return { states, samples, offset, delay };
}

function Chart({
  samples,
  field,
}: {
  samples: DesktopObservation["samples"];
  field: "cpuPercent" | "rssBytes";
}) {
  const from = samples[0]?.at;
  const to = samples.at(-1)?.at;
  if (from === undefined || to === undefined) return null;
  const peak = Math.max(...samples.map((sample) => sample[field]));
  const metric =
    field === "cpuPercent"
      ? peak.toFixed(1) + "% peak CPU"
      : Math.round(peak / 1048576) + " MiB peak memory";
  const max = Math.max(peak, field === "cpuPercent" ? 1 : 1048576);
  const path = samples
    .map(
      (sample, i) =>
        (i ? "L" : "M") +
        (((sample.at - from) * 300) / Math.max(to - from, 1)).toFixed(2) +
        " " +
        (32 - (30 * sample[field]) / max).toFixed(2),
    )
    .join(" ");
  return (
    <div>
      <span>{metric}</span>
      {samples.length > 1 && (
        <svg aria-hidden="true" viewBox="0 0 300 34" preserveAspectRatio="none">
          <path
            fill="none"
            stroke="currentColor"
            strokeWidth="1.75"
            vectorEffect="non-scaling-stroke"
            d={path}
          />
        </svg>
      )}
    </div>
  );
}

function Recording({
  load,
  runId,
  caseId,
  offset,
}: {
  load: NonNullable<History["loadMovie"]>;
  runId: string;
  caseId: string;
  offset?: number;
}) {
  const ref = useRef<HTMLVideoElement>(null);
  const [src, setSrc] = useState<string>();
  const [attempt, open] = useState(0);
  const [error, fail] = useState(false);
  useEffect(() => {
    if (!attempt) return;
    const abort = new AbortController();
    let url: string | undefined;
    void load(runId, caseId, abort.signal)
      .then((blob) => {
        if (abort.signal.aborted) return;
        url = URL.createObjectURL(blob);
        setSrc(url);
      })
      .catch(() => {
        if (!abort.signal.aborted) fail(true);
      });
    return () => {
      abort.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [load, runId, caseId, attempt]);
  useEffect(() => {
    const el = ref.current;
    if (el && el.readyState >= 1) {
      el.pause();
      if (offset !== undefined) el.currentTime = offset;
    }
  }, [offset, src]);
  if (src && !error)
    return (
      <>
        <video
          controls
          ref={ref}
          muted
          playsInline
          src={src}
          aria-label="Recorded test window"
          onLoadedMetadata={(e) => {
            if (offset !== undefined) e.currentTarget.currentTime = offset;
          }}
          onError={() => fail(true)}
        />
        {offset === undefined && <span>This step falls outside the recorded interval.</span>}
      </>
    );
  return (
    <button
      type="button"
      disabled={!!attempt && !error}
      onClick={() => {
        setSrc(undefined);
        fail(false);
        open((n) => n + 1);
      }}
    >
      <Video size={15} />
      {error
        ? "Recording unavailable · Try again"
        : attempt
          ? "Loading video…"
          : "Load window recording"}
    </button>
  );
}

export function DesktopDiagnostics({
  history,
  item,
  run,
  step,
}: {
  history: History;
  item: FlowCase;
  run: MapRun;
  step?: FlowStep;
}) {
  const trace = item.observation;
  const issue = item.finding && findings[item.finding];
  const window = trace && traceWindow(trace, step);
  const samples = window?.samples ?? [];
  const latest = window?.states.at(-1);
  const system = [
    item.build && "Build " + item.build,
    item.platform,
    item.initialState && "Start " + item.initialState.slice(0, 8),
  ]
    .filter(Boolean)
    .join(" · ");
  if (!trace && !issue && run.launchMode !== "trace" && !system) return null;
  return (
    <section data-slot="trace-panel" aria-label="Run diagnostics">
      {issue && (
        <p>
          <CircleAlert size={15} />
          <strong>{issue[0]}</strong> {issue[1]}
        </p>
      )}
      {system && <span>{system}</span>}
      {!trace && run.launchMode === "trace" && (
        <p>No verified recording was retained for this test.</p>
      )}
      {trace?.mode === "trace" && (
        <>
          {trace.issue && <p>{trace.issue}</p>}
          {trace.video?.coveredFrames && (
            <p>Video pauses where another window covered the test. Those frames were omitted.</p>
          )}
          {window?.delay && history.loadMovie && (
            <span>Recording starts {duration(window.delay)} into this step.</span>
          )}
          {trace.video && history.loadMovie && (
            <Recording
              key={JSON.stringify([run.id, item.id])}
              load={history.loadMovie}
              runId={run.id}
              caseId={item.id}
              offset={window?.offset}
            />
          )}
          {samples.length > 0 && (
            <div data-slot="trace-plots">
              <Chart samples={samples} field="cpuPercent" />
              <Chart samples={samples} field="rssBytes" />
            </div>
          )}
          {window && (
            <span>
              {samples.length} process {samples.length === 1 ? "sample" : "samples"} ·{" "}
              {window.states.length} observed {window.states.length === 1 ? "layout" : "layouts"}{" "}
              {step?.durationMs !== undefined && "in " + duration(step.durationMs)}
            </span>
          )}
          {latest && (
            <details>
              <summary>
                Last control layout · {latest.controls} controls · {latest.disabled} disabled
              </summary>
              <p>
                {Object.entries(latest.roles)
                  .map(([role, n]) => role + " × " + n)
                  .join(" · ")}
              </p>
            </details>
          )}
        </>
      )}
    </section>
  );
}
