import { useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  History,
  Route as RouteIcon,
  RotateCw,
} from "lucide-react";
import { Capture, Frame } from "../frames";
import { attention, duration, statusNames, type FlowCase, type FlowStatus } from "../model";
import type { Route, Screen, Visit } from "./screens";

export type Navigation = {
  onTrace: (item: FlowCase, index: number) => void;
  onReview?: (item: FlowCase, index: number) => void;
};
const count = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");

const recorded = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

function caption({ item, index }: Visit) {
  return item.title + " · Step " + (index + 1);
}

function CaptureViewer({ screen, onReview }: { screen: Screen } & Pick<Navigation, "onReview">) {
  const [cursor, choose] = useState<Visit>();
  const strip = useRef<HTMLDivElement>(null);
  const keyboard = useRef(false);
  const total = screen.captures.length;
  const current = cursor ? Math.max(0, screen.captures.indexOf(cursor)) : 0;
  const move = (next: number) => choose(screen.captures[next]);
  const start = Math.max(0, Math.min(current - 2, total - 5));
  const visit = screen.captures[current];
  useLayoutEffect(() => {
    if (!keyboard.current) return;
    keyboard.current = false;
    strip.current
      ?.querySelector<HTMLElement>('[aria-pressed="true"]')
      ?.focus({ preventScroll: true });
  }, [visit]);
  if (!visit?.step.frame) return null;
  const { step, item, index } = visit;
  const label = caption(visit) + " · " + step.label;
  return (
    <div data-slot="atlas-viewer">
      <Capture source={visit.step.frame} label={label}>
        <span title={label} aria-live="polite">
          {step.label}
        </span>
        {total > 1 && (
          <span data-slot="atlas-controls">
            <button
              type="button"
              aria-label="Previous capture"
              title="Previous capture"
              onClick={() => move((current + total - 1) % total)}
            >
              <ChevronLeft size={16} />
            </button>
            {current + 1} / {total}
            <button
              type="button"
              aria-label="Next capture"
              title="Next capture"
              onClick={() => move((current + 1) % total)}
            >
              <ChevronRight size={16} />
            </button>
          </span>
        )}
      </Capture>
      {total > 1 && (
        <div
          data-slot="atlas-filmstrip"
          role="toolbar"
          aria-label="Screen captures. Use arrow keys to browse."
          ref={strip}
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
            const next =
              event.key === "ArrowLeft"
                ? (current + total - 1) % total
                : event.key === "ArrowRight"
                  ? (current + 1) % total
                  : event.key === "Home"
                    ? 0
                    : event.key === "End"
                      ? total - 1
                      : undefined;
            if (next === undefined) return;
            event.preventDefault();
            if (next === current) return;
            keyboard.current = true;
            move(next);
          }}
        >
          {screen.captures.slice(start, start + 5).map((v, i) => {
            const pos = start + i;
            const text = caption(v);
            return (
              <button
                type="button"
                key={pos}
                aria-pressed={pos === current}
                aria-label={"Capture " + (pos + 1) + " of " + total + ", " + text}
                title={text}
                tabIndex={pos === current ? 0 : -1}
                onClick={() => move(pos)}
              >
                {v.step.frame && <Frame compact source={v.step.frame} label="" />}
              </button>
            );
          })}
        </div>
      )}
      <div data-slot="atlas-caption">
        <div aria-live="polite">
          <span title={label}>{caption(visit)}</span>
          {item.finishedAt !== undefined && (
            <time dateTime={new Date(item.finishedAt).toISOString()}>
              Run ended {recorded.format(item.finishedAt)}
            </time>
          )}
        </div>
        {onReview && (
          <button type="button" onClick={() => onReview(item, index)}>
            <History size={14} /> Review step
          </button>
        )}
      </div>
    </div>
  );
}

function Status({ status }: { status: FlowStatus }) {
  const Icon = attention(status) ? CircleAlert : status === "passed" ? CircleCheck : undefined;
  return (
    <span data-slot="atlas-status" data-tone={attention(status) ? "bad" : status}>
      {Icon && <Icon size={14} />} {statusNames[status]}
    </span>
  );
}

function VisitRow({ visit, onTrace, onReview }: Navigation & { visit: Visit }) {
  const { item, index, step } = visit;
  const label = item.title + ", step " + (index + 1);
  return (
    <li data-slot="atlas-visit">
      <strong>{item.title}</strong>
      <span>
        Step {index + 1}
        {step.durationMs !== undefined && " · " + duration(step.durationMs)}
      </span>
      <Status status={step.status} />
      <div>
        <button type="button" aria-label={"Trace " + label} onClick={() => onTrace(item, index)}>
          <RouteIcon size={14} /> Trace path
        </button>
        {onReview && step.status !== "planned" && step.status !== "skipped" && (
          <button
            type="button"
            aria-label={"Review " + label}
            onClick={() => onReview(item, index)}
          >
            <History size={14} /> Review
          </button>
        )}
      </div>
    </li>
  );
}

type Links = Navigation & { goTo: (id: string) => void };

function Visits({ visits, ...navigation }: Navigation & { visits: Visit[] }) {
  const [limit, setLimit] = useState(8);
  // A route shared across hundreds of tests should still open straight to
  // the failed steps. Keep their original order and exact step indices.
  const ordered = useMemo(() => {
    function rank({ step }: Visit) {
      if (attention(step.status)) return 0;
      if (step.status === "planned" || step.status === "skipped") return 2;
      return 1;
    }
    return [...visits].sort((a, b) => rank(a) - rank(b));
  }, [visits]);
  return (
    <>
      <ol>
        {ordered.slice(0, limit).map((visit) => (
          <VisitRow
            key={JSON.stringify([visit.item.id, visit.index])}
            visit={visit}
            {...navigation}
          />
        ))}
      </ol>
      {ordered.length > limit && (
        <button type="button" data-slot="atlas-more" onClick={() => setLimit(limit + 8)}>
          Show more steps ({ordered.length - limit} remaining)
        </button>
      )}
    </>
  );
}

function RouteRow({
  route,
  incoming,
  goTo,
  ...navigation
}: Links & { route: Route; incoming: boolean }) {
  const { step } = route.visits[0];
  const other = incoming ? route.from : route.to;
  const loop = route.from.id === route.to.id;
  const Arrow = incoming ? ArrowLeft : ArrowRight;
  const [open, setOpen] = useState(() => attention(route.status));
  return (
    <div data-slot="atlas-route">
      <div data-slot="atlas-endpoint">
        {loop ? (
          <span>
            <RotateCw size={15} /> Same screen
          </span>
        ) : (
          <button type="button" onClick={() => goTo(other.id)} aria-label={"Go to " + other.name}>
            <Arrow size={15} /> {other.name}
          </button>
        )}
        <Status status={route.status} />
      </div>
      <button
        type="button"
        aria-expanded={open}
        data-slot="atlas-action"
        onClick={() => setOpen(!open)}
      >
        {step.label} <ChevronDown size={15} />
      </button>
      {open && (
        <div data-slot="atlas-steps">
          {step.key && <code>{step.key}</code>}
          {step.check && <p>{step.check}</p>}
          <Visits visits={route.visits} {...navigation} />
        </div>
      )}
    </div>
  );
}

export function ScreenDetails({
  screen,
  back,
  ...links
}: Links & { screen: Screen; back: () => void }) {
  const { incoming, outgoing } = screen;
  return (
    <aside data-slot="atlas-inspector" aria-label="Screen details" tabIndex={-1}>
      <button type="button" data-slot="atlas-back" onClick={back}>
        <ChevronLeft size={16} /> All screens
      </button>
      <h2>{screen.name}</h2>
      <div data-slot="atlas-meta">
        {screen.target} · {count(screen.tests.size, "test")} ·{" "}
        {count(screen.captures.length, "capture")}
      </div>
      {screen.captures.length > 0 && <CaptureViewer screen={screen} onReview={links.onReview} />}
      {outgoing.length > 0 && (
        <section>
          <h3>
            Outgoing routes <span>{outgoing.length}</span>
          </h3>
          {outgoing.map((route) => (
            <RouteRow key={route.id} route={route} incoming={false} {...links} />
          ))}
        </section>
      )}
      {incoming.length > 0 && (
        <section>
          <h3>
            Incoming routes <span>{incoming.length}</span>
          </h3>
          {incoming.map((route) => (
            <RouteRow key={route.id} route={route} incoming {...links} />
          ))}
        </section>
      )}
    </aside>
  );
}
