import { ChevronsLeftRight, Columns2, LocateFixed, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { Capture } from "../frames";
import { canCompare, drawDifference, percent, type Difference, type Point } from "./difference";
import "./globals.css";

type Shot = { source: string; date: string };
type Image = HTMLImageElement;
type Mode = "Wipe" | "Changes" | "Selected" | "Baseline";

function dimensions(image: Image) {
  return image.naturalWidth + " × " + image.naturalHeight;
}

function Wipe({ selected, baseline }: { selected: Image; baseline: Image }) {
  const [position, setPosition] = useState(50);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus({ preventScroll: true }), []);
  return (
    <div data-slot="compare-wipe" style={{ "--divider": position + "%" } as CSSProperties}>
      <img alt="Baseline screenshot" src={baseline.src} draggable={false} />
      <img alt="Selected screenshot" src={selected.src} draggable={false} />
      <input
        ref={input}
        aria-label="Screenshot divider"
        type="range"
        min={0}
        max={100}
        value={position}
        aria-valuetext={position + "% selected, " + (100 - position) + "% baseline"}
        onChange={(e) => setPosition(e.currentTarget.valueAsNumber)}
      />
      <span aria-hidden="true">
        <ChevronsLeftRight size={17} />
      </span>
    </div>
  );
}

function ChangeSummary({
  result,
  total,
  locate,
}: {
  result?: Difference | null;
  total: number;
  locate: (point: Point) => void;
}) {
  if (result === null) return <span role="alert">Pixel comparison unavailable. Try Wipe.</span>;
  if (!result) return <span role="status">Comparing pixels…</span>;
  const { changed, first } = result;
  return (
    <span role="status" data-slot="compare-count">
      <b>{percent(changed, total)}</b>
      {changed.toLocaleString()} of {total.toLocaleString()} pixels changed
      {first && (
        <button
          type="button"
          title={"Inspect pixel (" + first.x + ", " + first.y + ")"}
          onClick={() => locate(first)}
        >
          <LocateFixed size={15} />
          First change
        </button>
      )}
    </span>
  );
}

function Viewer({
  selected,
  baseline,
  title,
  selectedDate,
  baselineDate,
  close,
}: {
  selected: Image;
  baseline: Image;
  title: string;
  selectedDate: string;
  baselineDate: string;
  close: () => void;
}) {
  const sameSize =
    selected.naturalWidth === baseline.naturalWidth &&
    selected.naturalHeight === baseline.naturalHeight;
  const [mode, setMode] = useState<Mode>(sameSize ? "Wipe" : "Selected");
  const [actual, setActual] = useState(false);
  const [point, setPoint] = useState<Point>();
  const [tolerance, setTolerance] = useState(0);
  const [result, setResult] = useState<Difference | null>();
  const viewport = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const image = mode === "Baseline" ? baseline : selected;
  const { naturalWidth: width, naturalHeight: height } = image;
  const pixels = sameSize && canCompare(width, height);
  useEffect(() => {
    if (mode !== "Changes" || !canvas.current) return;
    return drawDifference(canvas.current, selected, baseline, tolerance, (data) =>
      setResult(data ?? null),
    );
  }, [selected, baseline, mode, tolerance]);
  useLayoutEffect(() => {
    const pane = viewport.current;
    if (pane && point && actual) {
      pane.scrollLeft = point.x - pane.clientWidth / 2;
      pane.scrollTop = point.y - pane.clientHeight / 2;
    }
  }, [actual, point]);
  return (
    <>
      <header>
        <strong title={title}>{title}</strong>
        <button type="button" aria-label="Close screenshot comparison" onClick={close}>
          <X />
        </button>
      </header>
      <div data-slot="compare-tools">
        <div role="group" aria-label="Screenshot view">
          {(["Wipe", "Changes", "Selected", "Baseline"] as const).map((view) => (
            <button
              type="button"
              key={view}
              aria-pressed={mode === view}
              disabled={(view === "Wipe" && !sameSize) || (view === "Changes" && !pixels)}
              onClick={() => {
                if (view === mode) return;
                setMode(view);
                setResult(undefined);
                setPoint(undefined);
              }}
            >
              {view}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-pressed={actual}
          onClick={() => {
            setActual(!actual);
            setPoint(undefined);
          }}
        >
          Actual size
        </button>
      </div>
      <div data-slot="compare-legend">
        <span data-active={mode !== "Baseline"}>
          <strong>Selected</strong> {selectedDate} · {dimensions(selected)}
        </span>
        <span data-active={mode !== "Selected"}>
          <strong>Baseline</strong> {baselineDate} · {dimensions(baseline)}
        </span>
      </div>
      <div
        ref={viewport}
        data-slot="compare-viewport"
        data-flow-scroll=""
        tabIndex={0}
        role="region"
        aria-label="Screenshot comparison area"
      >
        <div
          data-slot="compare-layer"
          data-actual={actual}
          data-mode={mode}
          style={{ "--width": width + "px", "--aspect": width / height } as CSSProperties}
        >
          {mode !== "Changes" ? (
            <>
              {mode === "Baseline" && (
                <img alt="Baseline screenshot" src={baseline.src} draggable={false} />
              )}
              {mode === "Selected" && (
                <img alt="Selected screenshot" src={selected.src} draggable={false} />
              )}
              {mode === "Wipe" && <Wipe selected={selected} baseline={baseline} />}
            </>
          ) : (
            <>
              <canvas
                ref={canvas}
                aria-label="Changed pixels highlighted in pink"
                role="img"
                hidden={!result}
              />
              {point && actual && (
                <span
                  data-slot="compare-pin"
                  aria-hidden="true"
                  style={
                    { "--pixel-x": point.x + "px", "--pixel-y": point.y + "px" } as CSSProperties
                  }
                />
              )}
            </>
          )}
        </div>
      </div>
      <footer>
        {mode === "Changes" ? (
          <>
            <ChangeSummary
              result={result}
              total={width * height}
              locate={(first) => {
                setActual(true);
                setPoint({ ...first });
              }}
            />
            <label>
              Channel tolerance
              <select
                aria-label="Channel tolerance"
                title="Ignore changes up to this many levels per red, green, blue or alpha channel (0–255)."
                value={tolerance}
                onChange={(e) => {
                  setTolerance(Number(e.currentTarget.value));
                  setResult(undefined);
                  setPoint(undefined);
                }}
              >
                <option value={0}>Exact</option>
                <option value={8}>±8</option>
                <option value={24}>±24</option>
              </select>
            </label>
          </>
        ) : !sameSize ? (
          "Different image sizes. Switch between Selected and Baseline to inspect the originals."
        ) : !pixels ? (
          "These images are too large for a pixel comparison. Use Wipe to inspect changes."
        ) : mode === "Wipe" ? (
          "Drag the divider or use the arrow keys to reveal each screenshot."
        ) : (
          "Switch between Selected and Baseline to inspect the same area."
        )}
      </footer>
    </>
  );
}

export function ReviewImages({
  title,
  selected,
  baseline,
}: {
  title: string;
  selected?: Shot;
  baseline?: Shot;
}) {
  const [current, setCurrent] = useState<Image | null>(null);
  const [previous, setPrevious] = useState<Image | null>(null);
  const [open, setOpen] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const ready = !!(current?.naturalWidth && previous?.naturalWidth);
  useEffect(() => {
    if (open && !ready) {
      dialog.current?.close();
      setOpen(false);
    }
  }, [open, ready]);
  return (
    <>
      <div data-slot="review-images">
        {selected && (
          <Capture
            label={title + " · " + selected.date}
            source={selected.source}
            onImage={setCurrent}
          >
            Selected · {selected.date}
          </Capture>
        )}
        {baseline && (
          <Capture
            label={title + " · " + baseline.date}
            source={baseline.source}
            onImage={setPrevious}
          >
            Baseline · {baseline.date}
          </Capture>
        )}
      </div>
      {selected && baseline && (
        <>
          <button
            data-slot="compare-open"
            type="button"
            disabled={!ready}
            onClick={() => {
              setOpen(true);
              dialog.current?.showModal();
            }}
          >
            <Columns2 size={16} />
            Compare screenshots
          </button>
          <dialog
            ref={dialog}
            data-slot="compare-dialog"
            aria-label="Compare screenshots"
            onClose={() => setOpen(false)}
            onKeyDown={(e) => e.stopPropagation()}
          >
            {open && current && previous && (
              <Viewer
                title={title}
                selected={current}
                baseline={previous}
                selectedDate={selected.date}
                baselineDate={baseline.date}
                close={() => dialog.current?.close()}
              />
            )}
          </dialog>
        </>
      )}
    </>
  );
}
