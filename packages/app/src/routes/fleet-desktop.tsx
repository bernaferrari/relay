import { useEffect, useRef, useState } from "react";
import { ArrowUpRight, Monitor } from "lucide-react";
import { desktopReadiness, type FleetSnapshot, type FleetWorker } from "@relay/protocol/fleet";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@relay/ui-react/components/dialog";
import type { FleetService } from "../data/fleet-service";

const reasons = {
  held: "Inspect the hold before opening this desktop.",
  pause: "Pause this worker and wait for it to stop. An administrator can pause it.",
  waiting: "Waiting for the current assignment and worker process to stop.",
  agent: "Wait for the Mac agent to check in and finish pairing.",
  unavailable: "A current worker enrollment is required.",
};

export function FleetDesktop({
  worker,
  data,
  service,
}: {
  worker: FleetWorker;
  data: FleetSnapshot;
  service?: FleetService;
}) {
  const desktop = service?.desktop;
  if (
    !service ||
    !desktop?.workers.includes(worker.id) ||
    !service.permissions?.includes("desktop") ||
    (service.webRole !== "admin" && service.webRole !== "operator")
  )
    return null;
  const state = desktopReadiness(worker, data);
  return (
    <section className="grid gap-2 border-t pt-4" aria-label="Remote desktop">
      <h3 className="inline-flex items-center gap-2 text-sm font-semibold">
        <Monitor className="size-4" aria-hidden="true" />
        Remote desktop
      </h3>
      {state === "ready" && worker.controlRevision !== undefined ? (
        <Handoff
          key={worker.id + "-" + worker.controlRevision}
          worker={worker.id}
          revision={worker.controlRevision}
          desktop={desktop}
        />
      ) : (
        <p className="text-sm text-muted-foreground">
          {reasons[state === "ready" ? "unavailable" : state]}
        </p>
      )}
    </section>
  );
}

function Handoff({
  desktop,
  worker,
  revision,
}: {
  desktop: NonNullable<FleetService["desktop"]>;
  worker: string;
  revision: number;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const current = useRef<symbol | undefined>(undefined);
  // Leaving this selection, losing the service or seeing a new control
  // revision invalidates an in-flight response before navigation.
  useEffect(
    () => () => {
      current.current = undefined;
    },
    [],
  );
  function change(value: boolean) {
    current.current = undefined;
    setBusy(false);
    setOpen(value);
    setError(false);
  }
  async function proceed() {
    if (current.current) return;
    const request = Symbol();
    current.current = request;
    setBusy(true);
    setError(false);
    try {
      const url = await desktop.request(worker, revision);
      if (current.current === request) window.location.assign(url);
    } catch {
      if (current.current === request) {
        current.current = undefined;
        setBusy(false);
        setError(true);
      }
    }
  }
  return (
    <>
      <p className="text-sm text-muted-foreground">
        Automation is paused. Your organization’s gateway provides viewing and control.
      </p>
      <Button
        className="min-h-11 justify-self-start"
        variant="outline"
        onClick={() => change(true)}
      >
        Open desktop
        <ArrowUpRight aria-hidden="true" />
      </Button>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent>
          <DialogTitle>Open desktop for {worker}?</DialogTitle>
          <DialogDescription>
            This tab will open your organization’s desktop gateway. Sign in there to view or control
            the Mac. Others may have access. Coordinate before taking control.
          </DialogDescription>
          <p className="text-sm leading-5">
            Relay keeps automation paused until an administrator enables the worker. End the remote
            session before enabling it again.
          </p>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              Couldn’t open the gateway. Check your access and the worker’s current state.
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button className="min-h-11" variant="outline" onClick={() => change(false)}>
              Cancel
            </Button>
            <Button className="min-h-11" disabled={busy} onClick={() => void proceed()}>
              {busy ? "Checking worker…" : "Continue to gateway"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
