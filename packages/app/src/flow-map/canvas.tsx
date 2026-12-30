import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
} from "react";
import { Focus, Maximize, Minus, Plus, RotateCcw, Timer } from "lucide-react";
import { Card } from "./cards";
import { pathFor, statusNames, type Diagram, type Vertex } from "./model";
import {
  center,
  fit,
  focus,
  miniGeometry,
  wire,
  zoomAt,
  type Point,
  type Camera,
} from "./geometry";

type Props = {
  graph: Diagram;
  selected?: Vertex;
  onSelect: (node: Vertex) => void;
  onOpen: (node: Vertex) => void;
  request?: { id: string };
};

function mid(a: Point, b: Point) {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}
function distance(a: Point, b: Point) {
  return Math.max(1, Math.hypot(b.x - a.x, b.y - a.y));
}

export function Canvas({ graph, selected, onSelect, onOpen, request }: Props) {
  const stage = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [camera, setCamera] = useState<Camera>({ x: 0, y: 0, zoom: 1 });
  const [hover, setHover] = useState<Vertex>();
  const [panning, setPanning] = useState(false);
  const [timing, setTiming] = useState(false);
  const touches = useRef(new Map<number, Point>());
  const origin = useRef<Point | undefined>(undefined);
  const moved = useRef(false);
  const auto = useRef(true);
  const previousRequest = useRef<object | undefined>(undefined);
  const { width, height, entryY } = graph;
  useLayoutEffect(() => {
    const element = stage.current!;
    const resize = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    resize();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    if (!size.width || !size.height) return;
    if (auto.current) setCamera(fit({ width, height, entryY }, size, true));
  }, [width, height, entryY, size]);
  useLayoutEffect(() => {
    if (!size.width || !request || previousRequest.current === request) return;
    previousRequest.current = request;
    const target = graph.nodes.find((n) => n.id === request.id);
    if (target) {
      auto.current = false;
      setCamera((cam) => focus(cam, size, target));
    }
  }, [graph, request, size]);
  function zoom(factor: number) {
    auto.current = false;
    setCamera((cam) => zoomAt(cam, { x: size.width / 2, y: size.height / 2 }, cam.zoom * factor));
  }
  function showAll() {
    auto.current = false;
    setCamera(fit(graph, size));
  }
  function reset() {
    auto.current = true;
    setCamera(fit(graph, size, true));
  }
  function centerSelected() {
    if (selected) {
      auto.current = false;
      setCamera((cam) =>
        center(
          cam,
          size,
          { x: selected.x + selected.width / 2, y: selected.y + selected.height / 2 },
          1.08,
        ),
      );
    }
  }
  useEffect(() => {
    const element = stage.current!;
    function wheel(e: WheelEvent) {
      e.preventDefault();
      auto.current = false;
      const bounds = element.getBoundingClientRect();
      const at = { x: e.clientX - bounds.left, y: e.clientY - bounds.top };
      const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? element.clientHeight : 1;
      if (e.ctrlKey || e.metaKey)
        setCamera((cam) => zoomAt(cam, at, cam.zoom * Math.exp(-k * e.deltaY * 0.008)));
      else
        setCamera((cam) => ({
          ...cam,
          x: cam.x - k * (e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX),
          y: cam.y - (e.shiftKey ? 0 : k * e.deltaY),
        }));
    }
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  }, []);
  const point = (e: ReactPointerEvent) => {
    const bounds = stage.current!.getBoundingClientRect();
    return { x: e.clientX - bounds.left, y: e.clientY - bounds.top };
  };
  function start(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 && e.button !== 1) return;
    if ((e.target as HTMLElement).closest('[data-slot="flow-tools"],[data-slot="flow-mini"]'))
      return;
    const pt = point(e);
    if (!touches.current.size) {
      origin.current = pt;
      moved.current = false;
    }
    touches.current.set(e.pointerId, pt);
    if (!(e.target as HTMLElement).closest("button")) {
      e.currentTarget.focus({ preventScroll: true });
      e.currentTarget.setPointerCapture?.(e.pointerId);
    }
  }
  function move(e: ReactPointerEvent<HTMLDivElement>) {
    const prev = touches.current.get(e.pointerId);
    if (!prev || !origin.current) return;
    const now = point(e);
    const other = [...touches.current.entries()].find(([id]) => id !== e.pointerId)?.[1];
    if (!other && !moved.current && distance(origin.current, now) < 4) return;
    touches.current.set(e.pointerId, now);
    moved.current = true;
    auto.current = false;
    if (!panning) {
      setPanning(true);
      setHover(undefined);
    }
    e.currentTarget.setPointerCapture?.(e.pointerId);
    const a = other ? mid(prev, other) : prev,
      b = other ? mid(now, other) : now;
    setCamera((cam) => {
      const value = other
        ? zoomAt(cam, a, (cam.zoom * distance(now, other)) / distance(prev, other))
        : cam;
      return { ...value, x: value.x + b.x - a.x, y: value.y + b.y - a.y };
    });
  }
  function end(e: ReactPointerEvent) {
    touches.current.delete(e.pointerId);
    if (!touches.current.size) {
      origin.current = undefined;
      setPanning(false);
    }
  }
  const active = useMemo(() => {
    const trail = hover ?? selected;
    const set = new Set(pathForOptional(trail));
    if (trail)
      for (const test of trail.tests) {
        const leaf = graph.byCase.get(test.id);
        if (leaf) for (const node of pathFor(leaf)) set.add(node);
      }
    return set;
  }, [graph, selected, hover]);
  const mini = miniGeometry(graph, camera, size);
  const outside =
    camera.x < 0 ||
    camera.y < 0 ||
    camera.x + width * camera.zoom > size.width ||
    camera.y + height * camera.zoom > size.height;
  const timings = useMemo(() => {
    const durations = new Map<Vertex, number>();
    const maxima = { step: 0, case: 0, root: 0, group: 0 };
    for (const n of graph.nodes) {
      if (n.kind !== "case" && n.kind !== "step") continue;
      const ms = Math.max(
        ...n.tests.map(
          (test) => (n.kind === "case" ? test.durationMs : test.steps[n.index]?.durationMs) ?? 0,
        ),
      );
      if (ms > 0) durations.set(n, ms);
      maxima[n.kind] = Math.max(maxima[n.kind], ms);
    }
    return { durations, maxima };
  }, [graph]);
  const visible =
    graph.nodes.length < 250
      ? graph.nodes
      : graph.nodes.filter((n) => {
          const x = camera.x + n.x * camera.zoom,
            y = camera.y + n.y * camera.zoom;
          return (
            n === selected ||
            (x + n.width * camera.zoom > -200 &&
              x < size.width + 200 &&
              y + n.height * camera.zoom > -120 &&
              y < size.height + 120)
          );
        });
  const pointMini = useCallback(
    (e: ReactPointerEvent<HTMLElement>) => {
      const rect = e.currentTarget.getBoundingClientRect();
      const at = {
        x: ((e.clientX - rect.left) * width) / rect.width,
        y: ((e.clientY - rect.top) * height) / rect.height,
      };
      auto.current = false;
      setCamera((cam) => center(cam, size, at));
    },
    [width, height, size],
  );
  const zoomValue =
    (camera.zoom < 0.01 ? (camera.zoom * 100).toFixed(1) : Math.round(camera.zoom * 100)) + "%";
  return (
    <div
      ref={stage}
      data-slot="flow-stage"
      data-panning={panning}
      role="region"
      aria-label="Test map canvas"
      tabIndex={0}
      style={
        {
          "--fm-pan": camera.x + "px " + camera.y + "px",
          "--fm-grid": Math.max(10, 20 * camera.zoom) + "px",
        } as CSSProperties
      }
      onPointerDown={start}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onPointerLeave={(e) => {
        if (!e.currentTarget.hasPointerCapture?.(e.pointerId)) end(e);
      }}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.altKey || e.metaKey) return;
        if (e.key === "+" || e.key === "=") zoom(1.2);
        else if (e.key === "-") zoom(1 / 1.2);
        else if (e.key === "0") reset();
        else if (e.key.toLowerCase() === "f") {
          if (e.shiftKey) centerSelected();
          else showAll();
        } else if (["ArrowLeft", "ArrowRight", "ArrowDown", "ArrowUp"].includes(e.key)) {
          auto.current = false;
          setCamera((cam) => ({
            ...cam,
            x: cam.x + (e.key === "ArrowLeft" ? 90 : e.key === "ArrowRight" ? -90 : 0),
            y: cam.y + (e.key === "ArrowUp" ? 90 : e.key === "ArrowDown" ? -90 : 0),
          }));
        } else return;
        e.preventDefault();
      }}
    >
      <div
        data-slot="flow-world"
        data-ready={!!size.width}
        style={
          {
            "--fm-width": width + "px",
            "--fm-height": height + "px",
            transform: `translate3d(${camera.x}px,${camera.y}px,0) scale(${camera.zoom})`,
          } as CSSProperties
        }
      >
        <svg width={width} height={height} data-slot="flow-wires" aria-hidden="true">
          {graph.nodes
            .filter((n) => n.parent)
            .map((n) => (
              <path key={n.id} d={wire(n)} data-active={active.has(n)} data-result={n.status} />
            ))}
        </svg>
        {visible.map((n) => (
          <button
            key={n.id}
            type="button"
            data-node={n.kind}
            data-slot="flow-node"
            title={n.title + " · " + statusNames[n.status]}
            aria-label={n.title + " · " + statusNames[n.status]}
            aria-pressed={n === selected}
            data-linked={active.has(n)}
            data-result={n.status}
            data-children={n.children.length > 0}
            data-in={n.incoming}
            data-out={n.outgoing}
            style={
              {
                "--fm-width": n.width + "px",
                "--fm-height": n.height + "px",
                "--fm-x": n.x + "px",
                "--fm-y": n.y + "px",
              } as CSSProperties
            }
            onFocus={(e) => {
              if (e.target.matches(":focus-visible")) {
                auto.current = false;
                setCamera((cam) => focus(cam, size, n));
              }
            }}
            onPointerEnter={(e) => {
              if (!panning && e.pointerType === "mouse") setHover(n);
            }}
            onPointerLeave={() => setHover(undefined)}
            onClick={(e) => {
              if (!moved.current || e.detail === 0) onSelect(n);
            }}
            onDoubleClick={() => onOpen(n)}
          >
            <Card node={n} />
            {timing && timings.durations.has(n) && (
              <span aria-hidden="true" data-slot="flow-meter">
                <i
                  style={
                    {
                      "--fm-duration":
                        (100 * timings.durations.get(n)!) / timings.maxima[n.kind] + "%",
                    } as CSSProperties
                  }
                />
              </span>
            )}
          </button>
        ))}
      </div>
      <div data-slot="flow-tools" role="group" aria-label="Canvas controls">
        {timings.durations.size > 0 && (
          <>
            <button
              type="button"
              aria-label="Compare timings"
              aria-pressed={timing}
              title="Compare timings"
              onClick={() => setTiming(!timing)}
            >
              <Timer />
            </button>
            <i />
          </>
        )}
        <button
          type="button"
          aria-label="Zoom out"
          title="Zoom out (−)"
          onClick={() => zoom(1 / 1.2)}
        >
          <Minus />
        </button>
        <button
          type="button"
          data-slot="flow-pct"
          aria-label="Reset view"
          title="Reset view (0)"
          onClick={reset}
        >
          {zoomValue}
        </button>
        <button type="button" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoom(1.2)}>
          <Plus />
        </button>
        <i />
        <button type="button" aria-label="Fit map" title="Fit map (F)" onClick={showAll}>
          <Maximize />
        </button>
        {selected ? (
          <button
            type="button"
            aria-label="Center selection"
            title="Center selection (Shift F)"
            onClick={centerSelected}
          >
            <Focus />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Restore initial view"
            title="Restore initial view"
            onClick={reset}
          >
            <RotateCcw />
          </button>
        )}
      </div>
      {timing && (
        <div data-slot="flow-legend">
          {timings.maxima.step > 0
            ? "Tests and steps use separate scales. Shared steps use the longest time."
            : "Duration relative to the slowest test in view."}
        </div>
      )}
      {outside && (
        <div data-slot="flow-mini" aria-hidden="true" title="Drag to move around the map">
          <div
            data-slot="flow-mini-world"
            onPointerDown={(e) => {
              e.currentTarget.setPointerCapture(e.pointerId);
              pointMini(e);
            }}
            onPointerMove={(e) => {
              if (e.currentTarget.hasPointerCapture(e.pointerId)) pointMini(e);
            }}
            style={
              {
                "--fm-width": mini.width + "px",
                "--fm-height": mini.height + "px",
              } as CSSProperties
            }
          >
            <svg width={mini.width} height={mini.height} viewBox={`0 0 ${width} ${height}`}>
              {graph.nodes.map((n) => (
                <rect
                  key={n.id}
                  x={n.x}
                  y={n.y}
                  width={n.width}
                  height={n.height}
                  rx="10"
                  data-result={n.status}
                  data-linked={active.has(n)}
                />
              ))}
            </svg>
            <span
              style={
                {
                  "--fm-width": mini.w + "px",
                  "--fm-height": mini.h + "px",
                  "--fm-x": mini.left + "px",
                  "--fm-y": mini.top + "px",
                } as CSSProperties
              }
            />
          </div>
        </div>
      )}
    </div>
  );
}

function pathForOptional(node?: Vertex) {
  return node ? pathFor(node) : [];
}
