import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Camera, ChevronLeft, ChevronRight, History as Clock } from "lucide-react";
import { Mark } from "./cards";
import { dateLabel, runLabel, runMode, type History, type MapRun } from "./history";
import { duration, statusNames } from "./model";

export function RunPicker({ history }: { history: History }) {
  return (
    <select
      aria-label="Execution on map"
      value={history.current ?? ""}
      disabled={history.busy}
      onChange={(event) => history.select(event.currentTarget.value || undefined)}
    >
      <option value="">{history.overview}</option>
      {history.runs.map((r, i) => (
        <option value={r.id} key={r.id}>
          {i === 0 ? "Latest · " : ""}
          {statusNames[r.status]} · {dateLabel(r)}
          {runMode(r) && " · " + runMode(r)}
        </option>
      ))}
    </select>
  );
}

function Count({ run }: { run: MapRun }) {
  const total = run.results.size;
  if (!total) return <>{statusNames[run.status]}</>;
  const passed = Array.from(run.results.values()).filter((r) => r.status === "passed").length;
  return (
    <>
      {passed}/{total} passed
    </>
  );
}

export function RunStrip({
  runs,
  current,
  select,
  caseId,
  busy,
  overview,
}: {
  runs: MapRun[];
  current?: string;
  select: (id: string) => void;
  caseId?: string;
  busy?: boolean;
  overview?: string;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const [bounds, setBounds] = useState({ start: true, end: true });
  const [captures, setCaptures] = useState(false);
  const withImages = caseId ? [] : runs.filter((r) => r.availableCaptures);
  const canFilter = withImages.length > 0 && withImages.length < runs.length;
  const filtered = captures && canFilter && (!current || withImages.some((r) => r.id === current));
  const rows = caseId
    ? runs.filter((r) => r.results.has(caseId)).reverse()
    : filtered
      ? withImages
      : runs;
  useEffect(() => {
    if (current && runs.some((r) => r.id === current && !r.availableCaptures)) setCaptures(false);
  }, [current, runs]);
  const index = rows.findIndex((r) => r.id === current);
  const [offset, setOffset] = useState(0);
  const page = 36;
  const start = Math.min(offset, Math.max(0, rows.length - page));
  function measure() {
    const e = strip.current;
    if (!e) return;
    const left = e.scrollLeft <= 2,
      right = e.scrollLeft + e.clientWidth >= e.scrollWidth - 2;
    setBounds((last) =>
      last.start === left && last.end === right ? last : { start: left, end: right },
    );
  }
  useLayoutEffect(() => {
    const e = strip.current!;
    const resize = () => {
      const width = e.clientWidth - 4;
      if (width > 0) {
        const count = Math.max(1, Math.floor((width + 8) / 174));
        e.style.setProperty("--run-width", Math.max(1, (width + 8) / count - 8) + "px");
        const active = e.querySelector<HTMLElement>('[aria-pressed="true"]');
        if (
          active &&
          (active.offsetLeft < e.scrollLeft ||
            active.offsetLeft + active.offsetWidth > e.scrollLeft + e.clientWidth)
        )
          e.scrollLeft = active.offsetLeft - 2;
      }
      measure();
    };
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(e);
    return () => observer.disconnect();
  }, [rows.length, caseId]);
  useEffect(() => {
    setOffset(Math.max(0, index - 2));
  }, [current, caseId, index]);
  useEffect(() => {
    const e = strip.current!;
    const button = e.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (button) {
      const left = button.offsetLeft;
      if (left < e.scrollLeft || left + button.offsetWidth > e.scrollLeft + e.clientWidth)
        e.scrollLeft = Math.max(0, left - 2);
    } else e.scrollLeft = 0;
    measure();
  }, [current, start, caseId, filtered]);
  function move(direction: number) {
    const e = strip.current!;
    if (direction < 0 && bounds.start) setOffset(Math.max(start - page + 1, 0));
    else if (direction > 0 && bounds.end) setOffset(start + page - 1);
    else e.scrollBy({ left: direction * (e.clientWidth + 4) });
  }
  return (
    <section data-slot="run-strip" aria-label={caseId ? "Test runs" : "Project runs"}>
      {overview && (
        <button
          type="button"
          disabled={busy}
          aria-label={overview}
          data-slot="run-overview"
          aria-pressed={!current}
          onClick={() => select("")}
        >
          <Clock size={16} />
          <span>{overview}</span>
        </button>
      )}
      {canFilter && (
        <button
          type="button"
          data-slot="run-captures"
          disabled={busy}
          aria-pressed={filtered}
          title={filtered ? "Show all runs" : "Show only runs with captures"}
          aria-label="Runs with captures"
          onClick={() => {
            setCaptures(!filtered);
            if (!filtered && current && withImages[0] && !withImages.some((r) => r.id === current))
              select(withImages[0].id);
          }}
        >
          <Camera size={15} />
          <span>Captures</span>
        </button>
      )}
      <button
        type="button"
        aria-label={caseId ? "Older runs" : "Newer runs"}
        disabled={bounds.start && !start}
        onClick={() => move(-1)}
      >
        <ChevronLeft />
      </button>
      <div ref={strip} data-slot="run-track" onScroll={measure}>
        {rows.slice(start, start + page).map((run) => {
          const result = caseId ? run.results.get(caseId)! : run;
          const count = !caseId && run.availableCaptures;
          const label =
            runLabel(run, result) +
            (count ? " · " + count + (count === 1 ? " capture" : " captures") : "");
          return (
            <button
              key={run.id}
              type="button"
              data-slot="run-point"
              data-result={result.status}
              aria-label={label}
              title={label}
              aria-pressed={run.id === current}
              disabled={busy}
              onClick={() => select(run.id)}
            >
              <span>
                <Mark status={result.status} />
                {dateLabel(run)}
              </span>
              <span>
                {caseId ? (
                  statusNames[result.status]
                ) : run.status === "incomplete" ? (
                  "Incomplete"
                ) : (
                  <Count run={run} />
                )}
                {count ? (
                  <small data-slot="run-camera">
                    <Camera size={12} />
                    {count}
                  </small>
                ) : (
                  runMode(run) && (
                    <small title={runMode(run)}>
                      {run.launchMode === "trace"
                        ? "Trace"
                        : run.launchMode === "screenshots"
                          ? "Images"
                          : "Background"}
                    </small>
                  )
                )}
                <span>{duration(result.durationMs)}</span>
              </span>
            </button>
          );
        })}
      </div>
      <button
        type="button"
        aria-label={caseId ? "Newer runs" : "Older runs"}
        disabled={bounds.end && start + page >= rows.length}
        onClick={() => move(1)}
      >
        <ChevronRight />
      </button>
    </section>
  );
}
