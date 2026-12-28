import { Clock3, TriangleAlert } from "lucide-react";
import { projectRun, type FleetJob, type FleetWorker } from "@relay/protocol/fleet";
import { duration } from "./desktop-suite-format";
import { formatCount, plural, stamp } from "./fleet-summary";

const outlook = {
  "on-track": "On track",
  "at-risk": "At risk",
  late: "Likely to miss deadline",
  waiting: "Waiting for capacity",
};

export function FleetForecast({
  job,
  workers,
  now,
}: {
  job: FleetJob;
  workers: FleetWorker[];
  now: number;
}) {
  const forecast = projectRun(job, workers, now);
  if (!forecast) return null;
  const { state, finishAt, slots, planned, learned, overdueBatches, additionalSlots, spareMs } =
    forecast;
  const reserve = !!job.reserveMs;
  const margin =
    finishAt === null || spareMs === null
      ? null
      : finishAt > job.deadline
        ? duration(Math.ceil((finishAt - job.deadline) / 1000)) + " past deadline"
        : spareMs < 0
          ? duration(Math.ceil(-spareMs / 1000)) + " of reserve needed"
          : duration(Math.floor(spareMs / 1000)) + (reserve ? " spare after reserve" : " spare");
  const Icon = state === "on-track" ? Clock3 : TriangleAlert;
  const recommendation =
    additionalSlots === null
      ? "Allow a longer window or split large batches in the next plan."
      : additionalSlots > 0
        ? "Bring " +
          additionalSlots +
          " more compatible worker" +
          (additionalSlots === 1 ? "" : "s") +
          " online to " +
          (reserve ? "protect the reserve." : "meet the deadline.")
        : null;
  return (
    <section aria-label="Run forecast" className="grid gap-1 text-xs leading-5 tabular-nums">
      <div className="flex flex-wrap items-center gap-x-2">
        <strong className="inline-flex items-center gap-1.5 font-medium">
          <Icon
            aria-hidden="true"
            className={
              state === "on-track" ? "size-3.5 text-muted-foreground" : "size-3.5 text-warning"
            }
          />
          {outlook[state]}
        </strong>
        {finishAt !== null && finishAt <= 8_640_000_000_000_000 && (
          <span className="text-muted-foreground">
            Est. finish <time dateTime={new Date(finishAt).toISOString()}>{stamp(finishAt)}</time>
          </span>
        )}
      </div>
      <p className="text-muted-foreground">
        {[
          slots + " of " + plural(planned, "worker"),
          learned
            ? "History for " + formatCount(learned) + " of " + plural(job.tests, "test")
            : "Planned estimates",
          margin,
          overdueBatches ? plural(overdueBatches, "batch") + " over estimate" : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </p>
      {recommendation && <p>{recommendation}</p>}
    </section>
  );
}
