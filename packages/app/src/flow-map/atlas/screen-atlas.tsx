import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  Camera,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Grid2X2,
  Grid3X3,
  Monitor,
  ZoomIn,
  ZoomOut,
  Search,
  X,
} from "lucide-react";
import { ObservedLayouts } from "./observed-layouts";
import { Frame } from "../frames";
import { attention, type FlowCase } from "../model";
import { buildAtlas, filterScreens, type Screen } from "./screens";
import { ScreenDetails, type Navigation } from "./screen-details";
import "./globals.css";

const pageSize = 48;

// A route sketch keeps the grid useful before a run and for redacted reports.
// Use only the screen's real neighbours, never an earlier run's image.
function Neighbours({ screen }: { screen: Screen }) {
  const incoming = screen.outgoing.length === 0;
  const routes = incoming ? screen.incoming : screen.outgoing;
  const Arrow = incoming ? ArrowLeft : ArrowRight;
  const names = [...new Set(routes.map((r) => (incoming ? r.from.name : r.to.name)))];
  return (
    <span data-slot="atlas-sketch" aria-hidden="true">
      <span>
        <Monitor size={21} />
      </span>
      <span>
        {names.slice(0, 3).map((name) => (
          <span key={name}>
            <Arrow size={14} /> <span>{name}</span>
          </span>
        ))}
        {names.length > 3 && <small>+{names.length - 3} more</small>}
      </span>
    </span>
  );
}

function screenStatus(screen: Screen) {
  if (screen.issues) return "Needs attention";
  return screen.reached ? "Reached" : "No confirmed arrival";
}

function Tile({ screen, multi }: { screen: Screen; multi: boolean }) {
  const preview = screen.captures[0];
  const routes = screen.outgoing.length + screen.incoming.length;
  const Icon = screen.issues ? CircleAlert : screen.reached ? CircleCheck : CircleDashed;
  return (
    <>
      {preview ? (
        <Frame key={preview.step.frame} compact source={preview.step.frame!} label={screen.name} />
      ) : (
        <Neighbours screen={screen} />
      )}
      <span data-slot="atlas-tile-description">
        <span data-slot="atlas-tile-name">
          <span
            data-tone={screen.issues ? "bad" : screen.reached ? "passed" : "planned"}
            title={screenStatus(screen)}
          >
            <Icon size={16} />
          </span>
          <strong title={screen.name}>{screen.name}</strong>
        </span>
        <span data-slot="atlas-tile-info">
          {multi && <span title={screen.target}>{screen.target}</span>}
          <span>
            {routes} {routes === 1 ? "route" : "routes"}
          </span>
          {preview && (
            <span>
              <Camera size={13} />
              {screen.captures.length}
            </span>
          )}
          {screen.issues > 0 && (
            <span data-tone="bad">
              {screen.issues} {screen.issues === 1 ? "issue" : "issues"}
            </span>
          )}
        </span>
        <ChevronRight size={16} />
      </span>
    </>
  );
}

function Unmapped({ cases, onTrace, onReview }: Navigation & { cases: FlowCase[] }) {
  return (
    <details data-slot="atlas-unmapped">
      <summary>
        {cases.length === 1 ? "1 test has" : cases.length + " tests have"} steps without screen
        names
      </summary>
      <p>Only named transitions are shown here. Open a test to see its full path.</p>
      {cases.map((item) => {
        const index = Math.max(
          0,
          item.steps.findIndex((step) => attention(step.status)),
        );
        const review = (item.runId || item.finishedAt !== undefined) && onReview;
        return (
          <button type="button" key={item.id} onClick={() => (review || onTrace)(item, index)}>
            {item.title} <ChevronRight size={14} />
          </button>
        );
      })}
    </details>
  );
}

export function ScreenAtlas({ cases, ...navigation }: Navigation & { cases: FlowCase[] }) {
  const atlas = useMemo(() => buildAtlas(cases), [cases]);
  const [search, setSearch] = useState("");
  const [zoom, setZoom] = useState(false);
  const [large, setLarge] = useState(false);
  const [filter, setFilter] = useState("all");
  const [selection, select] = useState<string>();
  const [inspecting, inspect] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const intent = useRef<"back" | "open" | "neighbour" | "browse" | "resize" | null>(null);
  const filtered = useMemo(
    () => filterScreens(atlas.screens, search, filter),
    [atlas, search, filter],
  );
  const index = Math.max(
    0,
    filtered.findIndex((s) => s.id === selection),
  );
  const selected = filtered[index];
  const start = Math.floor(index / pageSize) * pageSize;
  const page = filtered.slice(start, start + pageSize);
  const multi = new Set(atlas.screens.map((s) => s.target)).size > 1;
  const reset = () => {
    setSearch("");
    setFilter("all");
  };
  const back = () => {
    intent.current = "back";
    inspect(false);
  };
  function goTo(id: string) {
    if (!filtered.some((s) => s.id === id)) reset();
    intent.current = "neighbour";
    select(id);
  }
  useLayoutEffect(() => {
    if (results.current) results.current.scrollTop = 0;
  }, [search, filter, start]);
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root || !intent.current) return;
    const tile = root.querySelector<HTMLElement>('[data-slot="atlas-tile"][aria-pressed="true"]');
    const detail = root.querySelector<HTMLElement>('[data-slot="atlas-inspector"]');
    if (intent.current === "back" || intent.current === "browse")
      tile?.focus({ preventScroll: true });
    else if (intent.current === "neighbour" || !tile?.getClientRects().length) {
      detail?.focus({ preventScroll: true });
    }
    tile?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    intent.current = null;
  }, [selected, inspecting, large]);

  return (
    <div
      ref={panel}
      data-slot="screen-atlas"
      data-inspecting={!!selected && inspecting}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        if (
          inspecting &&
          panel.current?.querySelector('[data-slot="atlas-back"]')?.getClientRects().length
        )
          back();
        else if (search || filter !== "all") reset();
        else return;
        e.stopPropagation();
        e.preventDefault();
      }}
    >
      <section data-slot="atlas-list" aria-label="Screen gallery">
        <header>
          <div data-slot="atlas-counts" aria-live="polite">
            <h2>
              {filtered.length !== atlas.screens.length && filtered.length + " of "}
              {atlas.screens.length} {atlas.screens.length === 1 ? "screen" : "screens"}
            </h2>
            <span title="Distinct routes with at least one passing step">
              {atlas.passed} of {atlas.routes} {atlas.routes === 1 ? "route" : "routes"} passed at
              least once
            </span>
          </div>
          {atlas.screens.length > 0 && (
            <div data-slot="atlas-tools">
              <label>
                <Search size={16} />
                <input
                  aria-label="Find screens, actions or tests"
                  type="search"
                  value={search}
                  placeholder="Find a screen"
                  onChange={(e) => setSearch(e.target.value)}
                />
                {search && (
                  <button
                    type="button"
                    onClick={() => setSearch("")}
                    aria-label="Clear screen search"
                  >
                    <X size={14} />
                  </button>
                )}
              </label>
              <select
                value={filter}
                aria-label="Filter screens"
                onChange={(e) => setFilter(e.target.value)}
              >
                <option value="all">All screens</option>
                <option value="captures">With captures</option>
                <option value="issues">Needs attention</option>
                <option value="unreached">No confirmed arrival</option>
              </select>
              <button
                type="button"
                data-slot="atlas-density"
                aria-label="Large screen cards"
                aria-pressed={large}
                title={large ? "Use compact cards" : "Use large cards"}
                onClick={() => {
                  intent.current = "resize";
                  setLarge(!large);
                }}
              >
                {large ? <Grid3X3 size={16} /> : <Grid2X2 size={16} />}
              </button>
              {atlas.screens.some((s) => s.captures.length) && (
                <button
                  type="button"
                  aria-label="Magnify screen previews"
                  title={
                    zoom ? "Fit whole windows" : "Magnify previews and move the pointer to inspect"
                  }
                  aria-pressed={zoom}
                  data-slot="atlas-zoom"
                  onClick={() => setZoom(!zoom)}
                >
                  {zoom ? <ZoomOut /> : <ZoomIn />}
                </button>
              )}
            </div>
          )}
        </header>
        <div data-slot="atlas-results" ref={results}>
          <ObservedLayouts cases={cases} {...navigation} />
          {filtered.length > 0 ? (
            <div
              data-slot="atlas-grid"
              data-zoom={zoom}
              data-large={large}
              role="toolbar"
              aria-label="Screens. Use arrow keys to browse and Enter to inspect."
              onKeyDown={(event) => {
                if (event.altKey || event.metaKey || event.shiftKey || event.ctrlKey) return;
                const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
                if (!keys.includes(event.key)) return;
                const grid = event.currentTarget;
                const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
                const destinations: Record<string, number> = {
                  ArrowLeft: index - 1,
                  ArrowRight: index + 1,
                  ArrowUp: index - columns,
                  ArrowDown: index + columns,
                  Home: 0,
                  End: filtered.length - 1,
                };
                event.preventDefault();
                const next = filtered[destinations[event.key] ?? index];
                if (!next || next === selected) return;
                intent.current = "browse";
                select(next.id);
              }}
            >
              {page.map((s) => (
                <button
                  type="button"
                  data-slot="atlas-tile"
                  key={s.id}
                  aria-label={[s.name, multi && s.target, screenStatus(s)]
                    .filter(Boolean)
                    .join(", ")}
                  aria-pressed={selected === s}
                  tabIndex={selected === s ? 0 : -1}
                  onPointerMove={
                    zoom
                      ? (event) => {
                          if (event.pointerType === "touch") return;
                          const host = event.currentTarget.querySelector<HTMLElement>(
                            '[data-slot="review-frame"]',
                          );
                          if (!host) return;
                          const rect = host.getBoundingClientRect();
                          const clamp = (n: number) => Math.max(0, Math.min(1, n)) * 100 + "%";
                          host.style.setProperty(
                            "--look-x",
                            clamp((event.clientX - rect.x) / rect.width),
                          );
                          host.style.setProperty(
                            "--look-y",
                            clamp((event.clientY - rect.y) / rect.height),
                          );
                        }
                      : undefined
                  }
                  onPointerLeave={
                    zoom
                      ? (event) => {
                          const host = event.currentTarget.querySelector<HTMLElement>(
                            '[data-slot="review-frame"]',
                          );
                          host?.style.removeProperty("--look-x");
                          host?.style.removeProperty("--look-y");
                        }
                      : undefined
                  }
                  onClick={() => {
                    intent.current = selected === s && inspecting ? null : "open";
                    select(s.id);
                    inspect(true);
                  }}
                >
                  <Tile screen={s} multi={multi} />
                </button>
              ))}
            </div>
          ) : (
            <div data-slot="atlas-empty" role="status">
              {atlas.screens.length ? (
                <>
                  <strong>No screens match</strong>
                  <button type="button" onClick={reset}>
                    Clear filters
                  </button>
                </>
              ) : (
                <>
                  <strong>No named screens in this view</strong>
                  <p>
                    Add routes with a source and destination in <code>relay.map.json</code> to
                    connect screens.
                  </p>
                </>
              )}
            </div>
          )}
          {atlas.unmapped.length > 0 && <Unmapped cases={atlas.unmapped} {...navigation} />}
        </div>
        {filtered.length > pageSize && (
          <nav data-slot="atlas-pages" aria-label="Screen pages">
            <button
              type="button"
              disabled={start === 0}
              onClick={() => select(filtered[start - pageSize]?.id)}
            >
              <ChevronLeft size={16} /> Previous
            </button>
            <span aria-live="polite">
              {start + 1}–{start + page.length} of {filtered.length}
            </span>
            <button
              type="button"
              disabled={start + pageSize >= filtered.length}
              onClick={() => select(filtered[start + pageSize]?.id)}
            >
              Next <ChevronRight size={16} />
            </button>
          </nav>
        )}
      </section>
      {selected && (
        <ScreenDetails
          key={selected.id}
          screen={selected}
          {...navigation}
          goTo={goTo}
          back={back}
        />
      )}
    </div>
  );
}
