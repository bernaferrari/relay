import { useState, useEffect } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { KeyRound, MonitorCheck } from "lucide-react";
import { Button } from "@relay/ui-react/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@relay/ui-react/components/dialog";
import type { FleetWorker } from "@relay/protocol/fleet";
import type { FleetService } from "../data/fleet-service";
import { stamp, timeAgo } from "./fleet-summary";

const alerts = {
  profile: "This release is no longer approved on the Mac. Choose an available release.",
  preflight: "The Mac could not prepare the release. Check its checkout, project and build paths.",
  start: "The worker stopped unexpectedly. Check the agent log before resuming.",
};
const live = (worker: FleetWorker, now: number) =>
  (worker.agent?.seenAt ?? -Infinity) + 45000 > now;
export function pendingRelease(worker: FleetWorker, now: number) {
  const a = worker.agent;
  return (
    !!a &&
    (a.seenAt !== undefined
      ? !live(worker, now) || !!a.issue || !a.current || a.current !== a.desired
      : a.paired || !!a.invitedUntil)
  );
}

type Change = { revision: number; profile?: string };
type Invite = { code: string; expiresAt: number };
export function FleetAgent({
  worker,
  now,
  service,
}: {
  worker: FleetWorker;
  now: number;
  service?: FleetService;
}) {
  const cache = useQueryClient();
  const manage = service?.manage;
  const agent = worker.agent;
  const connected = live(worker, now);
  const ready = worker.draining && !worker.online && !worker.jobId && !worker.quarantined;
  const [selection, setSelection] = useState<Change>();
  const [invite, setInvite] = useState<Invite>();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  useEffect(() => {
    if (!invite) return;
    const timer = setTimeout(
      () => setInvite(undefined),
      Math.max(0, Math.min(600000, invite.expiresAt - now)),
    );
    return () => clearTimeout(timer);
  }, [invite, now]);
  if (!worker.targets.length || (!manage && !agent)) return null;
  const revision = worker.controlRevision ?? 0;
  function close() {
    setSelection(undefined);
    setInvite(undefined);
    setError(false);
  }
  async function submit() {
    if (!selection || !manage || pending || selection.revision !== revision || !ready) return;
    setPending(true);
    setError(false);
    const common = { worker: worker.id, revision };
    try {
      const response = await manage(
        selection.profile
          ? { ...common, action: "configure", profile: selection.profile }
          : { ...common, action: "invite" },
      );
      if (response) setInvite(response);
      else close();
    } catch {
      setError(true);
    } finally {
      setPending(false);
      void cache.invalidateQueries({ queryKey: ["fleet", "status"] });
    }
  }
  const hint = agent?.issue
    ? alerts[agent.issue]
    : agent?.seenAt !== undefined && !connected
      ? "No recent agent heartbeat. Check the agent on the Mac."
      : agent?.desired && agent.desired !== agent.current
        ? "Waiting for the Mac to confirm " + agent.desired + "."
        : agent?.paired && !agent.seenAt
          ? "Start the agent on the paired Mac to confirm its release."
          : undefined;
  return (
    <section className="grid min-w-0 gap-2 border-t pt-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="inline-flex items-center gap-2 font-semibold">
          <MonitorCheck className="size-4" aria-hidden="true" />
          Mac agent
        </h3>
        {agent?.seenAt !== undefined && (
          <span className="text-xs text-muted-foreground">
            {connected ? "Connected" : "Last seen"} · {timeAgo(now, agent.seenAt)}
          </span>
        )}
      </div>
      {agent?.current && (
        <p className="wrap-anywhere">
          Current release · <strong>{agent.current}</strong>
        </p>
      )}
      {hint && (
        <p role="status" className="text-sm leading-5">
          {hint}
        </p>
      )}
      {manage &&
        (!ready ? (
          <p className="text-xs leading-5 text-muted-foreground">
            {worker.draining
              ? "Wait for the worker to disconnect before making changes."
              : "Pause the worker before pairing a Mac or switching releases."}
          </p>
        ) : (
          <>
            {connected && agent && (
              <div className="grid gap-2">
                <p className="text-xs text-muted-foreground">Releases approved on this Mac</p>
                <div className="flex flex-wrap gap-2">
                  {agent.profiles.map((profile) => (
                    <Button
                      key={profile}
                      className="min-h-11 max-w-full"
                      variant="outline"
                      disabled={profile === agent.desired}
                      onClick={() => setSelection({ profile, revision })}
                    >
                      <span className="truncate">{profile}</span>
                    </Button>
                  ))}
                </div>
              </div>
            )}
            {agent?.invitedUntil && (
              <p className="text-xs text-muted-foreground">
                Code expires {stamp(agent.invitedUntil)}
              </p>
            )}
            <Button
              className="min-h-11 justify-self-start"
              variant="outline"
              onClick={() => setSelection({ revision })}
            >
              <KeyRound aria-hidden="true" />
              {agent?.invitedUntil
                ? "Replace pairing code"
                : agent?.paired
                  ? "Pair another Mac"
                  : "Pair Mac"}
            </Button>
          </>
        ))}
      {manage && (
        <Dialog
          open={!!selection}
          onOpenChange={(open) => {
            if (!open && !pending) close();
          }}
        >
          <DialogContent className="max-h-[90dvh] min-w-0 gap-4 overflow-y-auto p-5">
            <DialogTitle className="pr-6 wrap-anywhere">
              {selection?.profile
                ? "Switch to " + selection.profile + "?"
                : "Pair a Mac with " + worker.id}
            </DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {selection?.profile
                ? "The agent will check the approved release on " +
                  worker.id +
                  ". The worker will stay paused until you enable it."
                : "A code works once for ten minutes. Pairing replaces the existing credential. Keep the code private."}
            </DialogDescription>
            {invite ? (
              <div className="grid min-w-0 gap-3 text-sm">
                {invite.expiresAt <= now ||
                (revision !== selection?.revision && agent?.invitedUntil !== invite.expiresAt) ? (
                  <p role="status">This code was used, replaced or expired.</p>
                ) : (
                  <>
                    <p>
                      Set COORDINATOR to the coordinator origin on the Mac. Copy the command first,
                      then copy the code and run it from your Relay checkout.
                    </p>
                    <code className="block min-w-0 rounded-lg bg-muted p-3 text-xs wrap-anywhere select-all">
                      {'pbpaste | pnpm e2e:host:agent enroll --url "$COORDINATOR" --worker ' +
                        worker.id +
                        ' --out "$HOME/relay-' +
                        worker.id +
                        '.json"'}
                    </code>
                    <div className="grid min-w-0 gap-1">
                      <span className="text-xs text-muted-foreground">
                        Pairing code · Expires {stamp(invite.expiresAt)}
                      </span>
                      <code className="block min-w-0 rounded-lg border p-3 font-medium wrap-anywhere select-all">
                        {invite.code}
                      </code>
                    </div>
                    <p>
                      Clear the clipboard after pairing, then start the agent with its private
                      profile file.
                    </p>
                  </>
                )}
                <Button className="min-h-11" onClick={close}>
                  Done
                </Button>
              </div>
            ) : (
              <>
                {(error || !ready || selection?.revision !== revision) && (
                  <p role="alert" className="text-sm">
                    Check the latest worker status. Close this dialog and try again.
                  </p>
                )}
                <div className="flex flex-wrap justify-end gap-2">
                  <Button className="min-h-11" variant="outline" disabled={pending} onClick={close}>
                    Cancel
                  </Button>
                  <Button
                    className="min-h-11"
                    disabled={pending || error || !ready || selection?.revision !== revision}
                    onClick={() => void submit()}
                  >
                    {pending
                      ? "Working…"
                      : selection?.profile
                        ? "Switch release"
                        : "Create pairing code"}
                  </Button>
                </div>
              </>
            )}
          </DialogContent>
        </Dialog>
      )}
    </section>
  );
}
