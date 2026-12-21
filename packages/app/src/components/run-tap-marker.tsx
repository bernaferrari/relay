import type { StoryAction } from "../data/run-story";
import type { ReportVideoTap } from "../data/run-report-model";

/** Rings what Relay pressed, aligned to the object-contain screenshot beneath. */
export function TargetRing({
  size,
  target,
}: {
  size: { width: number; height: number };
  target: NonNullable<StoryAction["target"]>;
}) {
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  const r = Math.max(14, Math.min(target.width, target.height) * 0.35, size.width * 0.012);
  return (
    <svg
      role="img"
      aria-label="Where Relay tapped"
      data-slot="run-tap-target"
      className="pointer-events-none absolute inset-0 z-10 size-full"
      viewBox={`0 0 ${size.width} ${size.height}`}
      preserveAspectRatio="xMidYMid meet"
    >
      <rect
        x={target.x}
        y={target.y}
        width={target.width}
        height={target.height}
        rx="6"
        className="fill-info/10 stroke-info"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx={cx}
        cy={cy}
        r={r}
        className="fill-info/25 stroke-info motion-reduce:hidden"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      >
        <animate
          attributeName="r"
          values={`${r * 0.6};${r * 1.4}`}
          dur="1.4s"
          repeatCount="indefinite"
        />
        <animate attributeName="opacity" values="1;0" dur="1.4s" repeatCount="indefinite" />
      </circle>
      <circle cx={cx} cy={cy} r={Math.max(4, r * 0.3)} className="fill-info" />
    </svg>
  );
}

export function VideoTapMarker({ tap }: { tap: ReportVideoTap }) {
  return (
    <svg
      role="img"
      aria-label="Recorded tap"
      className="pointer-events-none absolute inset-0 size-full"
      viewBox={`0 0 ${tap.viewport.width} ${tap.viewport.height}`}
      preserveAspectRatio="xMidYMid meet"
    >
      <circle
        cx={tap.x}
        cy={tap.y}
        r={Math.min(tap.viewport.width, tap.viewport.height) * 0.025}
        className="fill-background stroke-foreground"
        fillOpacity="0.28"
        strokeOpacity="0.75"
        strokeWidth="5"
        vectorEffect="non-scaling-stroke"
      />
      <circle
        cx={tap.x}
        cy={tap.y}
        r={Math.min(tap.viewport.width, tap.viewport.height) * 0.025}
        fill="none"
        className="stroke-background"
        strokeWidth="2"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
