/** @jsxImportSource react */
import type { AppMapObserved, AppMapObservedStatus } from "@relay/protocol";

/** What recent runs add to the map canvas: a status per screen. */
export type MapRunOverlay = {
  status?: ReadonlyMap<string, AppMapObservedStatus>;
};

const STATUS: Record<AppMapObservedStatus, { label: string; className: string }> = {
  passing: { label: "Passing in the latest run", className: "bg-success" },
  failing: { label: "The latest run failed here", className: "bg-destructive" },
  seen: { label: "Reached by runs", className: "bg-warning" },
  untested: { label: "No recent run reached this screen", className: "bg-muted-foreground/40" },
  new: { label: "New: a run added this screen since your last visit", className: "bg-brand" },
};

export function mapStatusLabel(status: AppMapObservedStatus): string {
  return STATUS[status].label;
}

/** A small colored dot next to a screen title; nothing when there is no run data. */
export function MapStatusDot({ status }: { status: AppMapObservedStatus | undefined }) {
  if (!status) return null;
  const { label, className } = STATUS[status];
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-status={status}
      className={`mr-1.5 mb-1 inline-block size-2 shrink-0 self-end rounded-full ${className}`}
    />
  );
}

/** "12 screens · 9 reached by recent runs · 2 failing · 3 new" in one line. */
export function mapCoverageLine(
  observed: AppMapObserved | undefined,
  fresh = 0,
): string | undefined {
  if (!observed) return undefined;
  const { known, tested, failing } = observed.summary;
  if (!known && !fresh) return undefined;
  return [
    `${known} ${known === 1 ? "screen" : "screens"}`,
    `${tested} reached by recent runs`,
    ...(failing ? [`${failing} failing`] : []),
    ...(fresh ? [`${fresh} new`] : []),
  ].join(" · ");
}

/**
 * The map's health at a glance: how much of the app is known, how much recent
 * runs reach, and what needs attention. Each count is its own chip so failing
 * and untested screens read before the totals.
 */
export function MapHealth({
  observed,
  fresh = 0,
  moves,
}: {
  observed: AppMapObserved | undefined;
  fresh?: number;
  moves?: number;
}) {
  if (!observed) return null;
  const { known, tested, failing } = observed.summary;
  if (!known && !fresh) return null;
  const untested = Math.max(0, known - tested);
  const chips: { key: string; text: string; tone: string; dot?: string }[] = [
    {
      key: "known",
      text: `${known} ${known === 1 ? "screen" : "screens"}${moves ? ` · ${moves} ${moves === 1 ? "move" : "moves"}` : ""}`,
      tone: "text-muted-foreground",
    },
    ...(failing
      ? [
          {
            key: "failing",
            text: `${failing} failing`,
            tone: "text-destructive",
            dot: "bg-destructive",
          },
        ]
      : []),
    { key: "tested", text: `${tested} tested`, tone: "text-muted-foreground", dot: "bg-success" },
    ...(untested
      ? [
          {
            key: "untested",
            text: `${untested} untested`,
            tone: "text-muted-foreground",
            dot: "border border-muted-foreground/60",
          },
        ]
      : []),
    ...(fresh ? [{ key: "new", text: `${fresh} new`, tone: "text-info", dot: "bg-info" }] : []),
  ];
  return (
    <ul
      aria-label="Map health"
      data-slot="map-health"
      className="m-0 flex min-w-0 list-none items-center gap-x-3 overflow-hidden p-0 text-xs whitespace-nowrap"
    >
      {chips.map((chip) => (
        <li
          key={chip.key}
          data-health={chip.key}
          className={`flex items-center gap-1.5 ${chip.tone}`}
        >
          {chip.dot ? (
            <span aria-hidden="true" className={`size-1.5 shrink-0 rounded-full ${chip.dot}`} />
          ) : null}
          {chip.text}
        </li>
      ))}
    </ul>
  );
}
