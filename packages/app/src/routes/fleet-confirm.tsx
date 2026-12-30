import { useRef, useState } from "react";
import type { FleetCommand, FleetIncident, FleetSnapshot } from "@relay/protocol";
import { activeJob, canRerun } from "./fleet-summary";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import { Checkbox } from "@relay/ui-react/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@relay/ui-react/components/dialog";
import type { FleetService } from "../data/fleet-service";

export type FleetIntent =
  | Exclude<FleetCommand, { action: "review" }>
  | { action: "review"; incident: FleetIncident; decision: "assign" | "resolve" };

function stillCurrent(request: FleetIntent, snapshot: FleetSnapshot) {
  switch (request.action) {
    case "review": {
      const previous = request.incident;
      const current = snapshot.incidents.find((i) => i.id === previous.id);
      return (
        current &&
        current.updatedAt === previous.updatedAt &&
        current.lastJob === previous.lastJob &&
        current.owner === previous.owner &&
        current.state === previous.state
      );
    }
    case "rerun":
      return snapshot.jobs.some(
        (j) =>
          j.id === request.jobId &&
          j.digest === request.digest &&
          canRerun(j, snapshot) &&
          (!request.scope || (j.status === "failed" && !!j.failedRerunTests)),
      );
    case "cancel":
      return snapshot.jobs.some(
        (j) => j.id === request.jobId && j.digest === request.digest && activeJob(j),
      );
    case "acknowledge": {
      const worker = snapshot.workers.find((w) => w.id === request.worker);
      const job = snapshot.jobs.find((j) => j.id === request.jobId);
      return (
        worker?.quarantined &&
        worker.jobId === request.jobId &&
        worker.index === request.index &&
        worker.recoveryId === request.recoveryId &&
        job?.shards.some(
          (s) => s.index === request.index && s.updatedAt === request.expectedUpdatedAt,
        )
      );
    }
    case "enable":
    case "drain":
      return snapshot.workers.some(
        (w) =>
          w.id === request.worker &&
          !w.quarantined &&
          w.draining === (request.action === "enable") &&
          (w.controlRevision ?? 0) === request.expectedRevision,
      );
  }
}

function confirmation(request: FleetIntent) {
  switch (request.action) {
    case "drain":
      return {
        title: "Pause " + request.worker + "?",
        body: "The worker will finish any current assignment, then stop accepting work. Other workers can still take queued tests.",
        submit: "Pause worker",
        done: "Worker set to pause.",
      };
    case "enable":
      return {
        title: "Enable " + request.worker + "?",
        body: "This worker can take assignments again. If you use an agent, it will start the worker automatically.",
        submit: "Enable worker",
        done: "Worker enabled.",
      };
    case "acknowledge":
      return {
        title: "Release the hold on " + request.worker + "?",
        body:
          "Run " +
          request.jobId +
          " stopped during batch " +
          request.index +
          ". Check for remaining processes and changes to the app, accounts and devices. Shared resources will become available to other workers. This worker stays paused.",
        submit: "Release hold",
        done: "Hold released. The worker remains paused.",
      };
    case "rerun":
      if (request.scope === "failed")
        return {
          title: "Rerun failures from " + request.jobId + "?",
          body: "Relay will repeat failed tests and their entire serial groups on the original build. This can repeat changes to apps, accounts and devices. The original verdict stays in history.",
          submit: "Rerun failures",
          done: "Failed tests queued.",
        };
      return {
        title: "Rerun " + request.jobId + "?",
        body: "A new run will repeat the entire test selection on the original build. This can repeat changes to apps, accounts and devices. The existing results stay in history.",
        submit: "Rerun tests",
        done: "Rerun queued.",
      };
    case "cancel":
      return {
        title: "Cancel " + request.jobId + "?",
        body: "Queued tests will stop. A worker that already started may have changed the app and will be held for inspection. This cannot be undone.",
        submit: "Cancel run",
        done: "Run cancelled. Check for workers on hold.",
      };
    case "review":
      return request.decision === "resolve"
        ? {
            title: "Resolve this investigation?",
            body: "A clean run covered the affected tests. Confirm that you checked the recovery. The earlier failed run keeps its verdict.",
            submit: "Resolve",
            done: "Investigation resolved.",
          }
        : {
            title: "Assign investigation",
            body: "Use a public team or owner label. Anyone with fleet access can see this label.",
            submit: "Save owner",
            done: "Owner updated.",
          };
  }
}

export function FleetConfirm({
  request,
  close,
  service,
  settled,
  allowed,
  snapshot,
}: {
  request: FleetIntent;
  close: () => void;
  service: FleetService;
  settled: (message?: string, jobId?: string) => Promise<void>;
  allowed: boolean;
  snapshot: FleetSnapshot | undefined;
}) {
  const [owner, setOwner] = useState(
    request.action === "review" ? (request.incident.owner ?? "") : "",
  );
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const [error, setError] = useState(false);
  const copy = confirmation(request);
  const current = snapshot && stillCurrent(request, snapshot);
  const validOwner = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(owner.trim());
  const valid =
    allowed &&
    current &&
    !error &&
    !busy &&
    (request.action !== "review" || validOwner) &&
    (request.action !== "acknowledge" || ack);
  async function submit() {
    if (!valid || started.current) return;
    started.current = true;
    const command: FleetCommand =
      request.action === "review"
        ? {
            action: "review",
            id: request.incident.id,
            jobId: request.incident.lastJob,
            owner: owner.trim(),
            decision: request.decision,
            expectedOwner: request.incident.owner ?? null,
            expectedUpdatedAt: request.incident.updatedAt,
          }
        : request;
    setBusy(true);
    try {
      const result = await service.command(command);
      await settled(copy.done, command.action === "rerun" ? result.jobId : undefined);
      close();
    } catch {
      setError(true);
      await settled();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
    >
      <DialogContent
        className="max-h-[90dvh] gap-4 overflow-y-auto p-6 sm:max-w-md"
        showCloseButton={!busy}
      >
        <DialogTitle className="pr-6 wrap-anywhere">{copy.title}</DialogTitle>
        <DialogDescription className="wrap-anywhere">{copy.body}</DialogDescription>
        <form
          className="grid min-w-0 gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {request.action === "review" && (
            <label className="grid gap-1.5 text-sm font-medium">
              Owner
              <Input
                autoComplete="off"
                maxLength={96}
                required
                value={owner}
                disabled={!allowed || !current || busy || error}
                onChange={(e) => setOwner(e.currentTarget.value)}
                placeholder="desktop-team"
                className="h-11 text-base md:text-sm"
                aria-describedby="owner-help"
              />
              <span className="text-xs font-normal text-muted-foreground" id="owner-help">
                Start with a letter or number. Use letters, numbers, dots, dashes or underscores.
              </span>
            </label>
          )}
          {request.action === "acknowledge" && (
            <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 text-sm">
              <Checkbox
                checked={ack}
                className="mt-0.5"
                onCheckedChange={(v) => setAck(v === true)}
                disabled={!allowed || !current || busy || error}
              />
              I confirmed the work stopped and checked its effects on the app and devices.
            </label>
          )}
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              Couldn’t confirm this change. Close this dialog and check the latest state before
              trying again.
            </p>
          ) : (
            !busy &&
            (!allowed || !current) && (
              <p role="alert" className="text-sm text-warning-foreground">
                {allowed
                  ? "This selection changed. Close and review the latest details."
                  : "Live operator access is required. Refresh the fleet before continuing."}
              </p>
            )
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={busy}
              onClick={close}
            >
              {error ? "Close" : "Go back"}
            </Button>
            {!error && (
              <Button
                type="submit"
                disabled={!valid}
                className="min-h-11"
                variant={request.action === "cancel" ? "destructive" : "default"}
              >
                {busy ? "Saving…" : copy.submit}
              </Button>
            )}
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
