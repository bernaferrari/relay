import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Button } from "@relay/ui-react/components/button";
import { History, ChevronRight } from "lucide-react";
import type { FleetEvent, FleetJob } from "@relay/protocol/fleet";
import type { FleetService } from "../data/fleet-service";
import { stamp, activeJob } from "./fleet-summary";
const eventTitle: Record<FleetEvent["action"], string> = {
  rerun: "Rerun requested",
  submitted: "Run submitted",
  reserved: "Batch reserved",
  launched: "Launch approved",
  returned: "Returned to queue",
  held: "Worker on hold",
  passed: "Batch passed",
  failed: "Batch failed",
  cancelled: "Run cancelled",
  expired: "Deadline reached",
  restored: "Backup restored",
  acknowledge: "Hold released",
  enable: "Worker enabled",
  drain: "Worker paused",
  assign: "Owner changed",
  resolve: "Investigation resolved",
  invalidated: "Evidence invalidated",
  reconfigured: "Fleet updated",
};

export function RunActivity({ service, job }: { service: FleetService; job: FleetJob }) {
  const [open, setOpen] = useState(false);
  const [limit, setLimit] = useState(8);
  const log = useQuery({
    queryKey: ["fleet", "events", job.id, job.status, job.rerunJobId],
    queryFn: () => service.events(job.id),
    enabled: open,
    retry: false,
    refetchInterval: open && activeJob(job) ? 8000 : false,
    staleTime: 0,
    gcTime: 0,
  });
  const events = log.data?.events ?? [];
  return (
    <details className="group/log min-w-0 border-t" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <History className="size-4 text-muted-foreground" aria-hidden="true" />
        Run activity
        <ChevronRight className="ml-auto size-4 group-open/log:rotate-90" aria-hidden="true" />
      </summary>
      {open && (
        <div className="grid gap-2">
          {log.isError ? (
            <p role="alert" className="text-sm">
              Couldn’t refresh activity.{" "}
              <Button variant="link" onClick={() => void log.refetch()}>
                Retry
              </Button>
            </p>
          ) : log.isPending ? (
            <p role="status" className="text-sm">
              Loading activity…
            </p>
          ) : !events.length ? (
            <p className="text-sm text-muted-foreground">No recorded activity.</p>
          ) : null}
          <ol className="grid gap-3 text-xs">
            {events.slice(0, limit).map((event, index) => (
              <li key={index} className="flex items-baseline gap-2">
                <time
                  title={stamp(event.at)}
                  className="shrink-0 text-muted-foreground tabular-nums"
                >
                  {new Date(event.at).toISOString().slice(11, 19)} UTC
                </time>
                <span className="min-w-0 wrap-anywhere">
                  {[
                    eventTitle[event.action],
                    event.index ? "Batch " + event.index : undefined,
                    event.worker,
                    event.owner,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </li>
            ))}
          </ol>
          {limit < events.length && (
            <Button variant="outline" className="min-h-11" onClick={() => setLimit((n) => n + 20)}>
              Earlier activity
            </Button>
          )}
        </div>
      )}
    </details>
  );
}
