import { useState, type ReactNode, type CSSProperties } from "react";
import { RunActivity } from "./fleet-run-activity";
import { FleetDesktop } from "./fleet-desktop";
import { FleetAgent, pendingRelease } from "./fleet-agent";
import { InspectTest } from "./fleet-inspection";
import { FleetForecast } from "./fleet-forecast";
import { Button } from "@relay/ui-react/components/button";
import {
  ArrowUpRight,
  ChevronRight,
  Check,
  Pause,
  Play,
  ShieldCheck,
  UserRound,
  OctagonX,
  RotateCcw,
} from "lucide-react";
import type { FleetIncident, FleetJob, FleetWorker, FleetSnapshot } from "@relay/protocol/fleet";
import { fleetAllowed, type FleetRole } from "@relay/protocol/fleet";
import { BatchResults } from "./fleet-case-results";
import type { FleetService } from "../data/fleet-service";
import {
  activeJob,
  canRerun,
  diagnosis,
  formatCount,
  incidentStates,
  incidentTitle,
  jobCounts,
  jobStates,
  plural,
  stamp,
  timeAgo,
  testProgress,
  runTitle,
  workerState,
  type GoToFleet,
  type State,
  type Tone,
} from "./fleet-summary";
import type { FleetIntent } from "./fleet-confirm";

export type FleetControls = {
  go: GoToFleet;
  role: FleetRole;
  cases?: FleetService["cases"];
  ask?: (intent: FleetIntent) => void;
  data: FleetSnapshot;
  service?: FleetService;
};

const dots: Record<Tone, string> = {
  good: "bg-success",
  active: "bg-primary",
  bad: "bg-destructive",
  warn: "bg-warning",
  muted: "bg-muted-foreground/60",
};
export function FleetState({ state }: { state: State }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 text-xs font-medium">
      <span className={"size-2 rounded-full " + dots[state.tone]} aria-hidden="true" />
      {state.label}
    </span>
  );
}
function Details({ items }: { items: [string, ReactNode][] }) {
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-5 gap-y-2 text-sm">
      {items.map(
        ([key, value]) =>
          value != null && (
            <div key={key} className="contents">
              <dt className="text-muted-foreground">{key}</dt>
              <dd className="m-0 min-w-0 text-right font-medium wrap-anywhere tabular-nums">
                {value}
              </dd>
            </div>
          ),
      )}
    </dl>
  );
}

function Title({ title, state, sub }: { title: string; state: State; sub: string }) {
  return (
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="min-w-0 text-lg font-semibold tracking-tight wrap-anywhere">{title}</h2>
        <FleetState state={state} />
      </div>
      <p className="text-sm text-muted-foreground wrap-anywhere">{sub}</p>
    </div>
  );
}
function Note({ children }: { children: ReactNode }) {
  return (
    <div className="grid gap-1 rounded-lg bg-muted/60 p-3.5 text-sm leading-5 wrap-anywhere">
      {children}
    </div>
  );
}
function Jump({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <Button
      variant="soft"
      onClick={onClick}
      className="-mx-2 h-auto min-h-11 max-w-full justify-start whitespace-normal text-left"
    >
      <span className="min-w-0 wrap-anywhere">{children}</span>
      <ArrowUpRight aria-hidden="true" />
    </Button>
  );
}

export function RunBar({ job }: { job: FleetJob }) {
  const { reported } = jobCounts(job);
  return (
    <div
      aria-label={formatCount(reported) + " of " + formatCount(job.tests) + " tests reported"}
      role="img"
      className="flex h-2 min-w-0 gap-px overflow-hidden rounded-sm bg-background"
    >
      {testProgress(job).map((part) => (
        <span
          key={part.key}
          title={part.label}
          className={
            "flex-(--cases) " +
            (part.key === "queued" || part.key === "cancelled"
              ? "bg-muted-foreground/20"
              : dots[part.tone])
          }
          style={{ "--cases": part.weight } as CSSProperties}
        />
      ))}
    </div>
  );
}
function allowed(
  c: FleetControls,
  action: "rerun" | "cancel" | "acknowledge" | "drain" | "enable" | "resolve" | "assign" | "events",
) {
  if (c.service?.permissions !== undefined) return c.service.permissions.includes(action);
  return action === "events"
    ? c.role !== "viewer"
    : fleetAllowed(c.role, action === "assign" || action === "resolve" ? "review" : action);
}

export function RunDetails({ job, controls }: { job: FleetJob; controls: FleetControls }) {
  const { data, ask, go, service } = controls;
  const { reported, blocked, queued } = jobCounts(job);
  const [limit, setLimit] = useState(6);
  const [all, setAll] = useState(false);
  const problem = job.shards.filter((s) => s.state === "failed" || s.state === "blocked");
  const issues = data.incidents.filter((i) =>
    i.triage ? i.triage.evidence.jobId === job.id : i.lastJob === job.id,
  );
  const failures =
    job.status === "failed" && job.failedRerunTests && job.failedRerunTests < job.tests
      ? job.failedRerunTests
      : undefined;
  function rerun(scope?: "failed") {
    ask?.({
      action: "rerun",
      jobId: job.id,
      digest: job.digest,
      requestId: crypto.randomUUID(),
      ...(scope && { scope }),
    });
  }
  const badOnly = !all && problem.length > 0;
  const rows = badOnly ? problem : job.shards;
  const eligible = data.workers.filter(
    (w) => w.targets.includes(job.target) && (!w.matchingJobs || w.matchingJobs.includes(job.id)),
  );
  const waiting =
    queued > 0 &&
    !eligible.some(
      (w) =>
        w.online &&
        !w.draining &&
        !w.quarantined &&
        !w.mismatch &&
        (!w.jobId || w.jobId === job.id) &&
        workerState(w, data.workers).label !== "Waiting",
    );
  return (
    <>
      <Title
        title={runTitle(job)}
        state={jobStates[job.status]}
        sub={job.target + " · " + stamp(job.createdAt)}
      />
      <div className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-x-2 text-sm tabular-nums">
          <span>
            <strong>{formatCount(reported)}</strong> of {formatCount(job.tests)} tests reported
          </span>
          <span className="text-xs text-muted-foreground">
            {plural(job.shards.length, "batch")}
          </span>
        </div>
        <RunBar job={job} />
        <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {testProgress(job).map((part) => (
            <FleetState key={part.key} state={part} />
          ))}
        </div>
      </div>
      {job.failureSubset && (
        <p className="text-sm text-muted-foreground">
          This run covers previous failures and their serial groups. The original run keeps its
          verdict.
        </p>
      )}
      <FleetForecast job={job} workers={data.workers} now={data.now} />
      {(job.rerunOf ||
        job.rerunJobId ||
        (ask && !activeJob(job) && allowed(controls, "rerun"))) && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {job.rerunOf && <Jump onClick={() => go("runs", job.rerunOf)}>Previous run</Jump>}
          {job.rerunJobId ? (
            <Jump onClick={() => go("runs", job.rerunJobId)}>View rerun</Jump>
          ) : ask && allowed(controls, "rerun") && canRerun(job, data) ? (
            <>
              {failures && (
                <Button className="min-h-11" onClick={() => rerun("failed")}>
                  <RotateCcw aria-hidden="true" />
                  Rerun failures ({formatCount(failures)})
                </Button>
              )}
              <Button
                className="min-h-11"
                variant={job.status === "passed" || failures ? "outline" : "default"}
                onClick={() => rerun()}
              >
                {!failures && <RotateCcw aria-hidden="true" />}
                {failures ? "Rerun all (" + formatCount(job.tests) + ")" : "Rerun tests"}
              </Button>
            </>
          ) : (
            job.rerunBlocked && (
              <p className="text-sm text-muted-foreground">
                Submit a new plan after restoring a backup.
              </p>
            )
          )}
        </div>
      )}
      {waiting && (
        <Note>
          <strong>No matching worker available</strong>Check the build, desktop session and shared
          device reservations.
          <div>
            <Jump onClick={() => go("workers")}>Inspect workers</Jump>
          </div>
        </Note>
      )}
      {blocked > 0 && (
        <Note>
          <strong>{plural(blocked, "test")} in blocked batches</strong>Check any interrupted actions
          on the worker before starting a new run.
        </Note>
      )}
      {job.prunedAt != null && (
        <Note>Raw reports were archived. Use the saved release export for this run.</Note>
      )}
      <Details
        items={[
          ["Run ID", job.rerunOf ? <code className="text-xs select-all">{job.id}</code> : null],
          ["Deadline", stamp(job.deadline)],
          ["Schedule", job.schedule?.name ?? "Manual"],
          ["Queued tests", formatCount(queued)],
        ]}
      />
      {issues.length > 0 && (
        <div className="grid justify-items-start border-t pt-2">
          {issues.slice(0, 3).map((i) => (
            <Jump key={i.id} onClick={() => go("investigations", i.id)}>
              {incidentTitle(i)} · {plural(i.affected, "test")}
            </Jump>
          ))}
          {issues.length > 3 && (
            <Jump onClick={() => go("investigations")}>All investigations</Jump>
          )}
        </div>
      )}
      <section className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-1">
          <h3 className="text-sm font-semibold">{badOnly ? "Batches to review" : "Batches"}</h3>
          {!!problem.length && problem.length < job.shards.length && (
            <Button
              variant="link"
              className="min-h-11"
              onClick={() => {
                setAll(!all);
                setLimit(6);
              }}
            >
              {badOnly ? "Show all" : "Only issues"}
            </Button>
          )}
        </div>
        <ol className="mt-2 divide-y border-y">
          {rows.slice(0, limit).map((s) => (
            <li key={s.index} className="grid gap-1 py-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">Batch {s.index}</span>
                <FleetState state={jobStates[s.state]} />
              </div>
              <div className="text-xs text-muted-foreground wrap-anywhere">
                {[plural(s.tests, "test"), s.worker].filter(Boolean).join(" · ")}
              </div>
              {controls.cases &&
                job.prunedAt === undefined &&
                (s.state === "passed" || s.state === "failed") && (
                  <BatchResults
                    inspect={service?.inspect}
                    read={controls.cases}
                    job={job}
                    batch={s}
                  />
                )}
              {s.reason && <p className="text-xs leading-5 wrap-anywhere">{s.reason}</p>}
              {data.workers.some(
                (w) => w.jobId === job.id && w.index === s.index && w.quarantined,
              ) &&
                s.worker && (
                  <div>
                    <Jump onClick={() => go("workers", s.worker)}>Inspect worker</Jump>
                  </div>
                )}
            </li>
          ))}
        </ol>
        {limit < rows.length && (
          <Button
            variant="ghost"
            className="min-h-11 w-full"
            onClick={() => setLimit((n) => n + 12)}
          >
            Show more batches
          </Button>
        )}
      </section>
      {service && allowed(controls, "events") && <RunActivity service={service} job={job} />}
      {activeJob(job) && ask && allowed(controls, "cancel") && (
        <div>
          <Button
            variant="outline"
            className="min-h-11"
            onClick={() => ask({ action: "cancel", jobId: job.id, digest: job.digest })}
          >
            <OctagonX aria-hidden="true" />
            Cancel run
          </Button>
        </div>
      )}
    </>
  );
}

export function WorkerDetails({
  worker,
  controls,
}: {
  worker: FleetWorker;
  controls: FleetControls;
}) {
  const { data, go, ask } = controls;
  const state = workerState(worker, data.workers);
  const job = data.jobs.find((j) => j.id === worker.jobId);
  const shard = job?.shards.find((s) => s.index === worker.index);
  return (
    <>
      <Title title={worker.id} state={state} sub={worker.targets.join(" · ") || "Retired worker"} />
      <Details
        items={[
          [
            "Worker connection",
            worker.online ? "Online" : worker.agent && worker.draining ? "Stopped" : "Offline",
          ],
          ["Last check-in", timeAgo(data.now, worker.seenAt)],
          ["Assignment", worker.index ? "Batch " + worker.index : "None"],
        ]}
      />
      {state.hint && (
        <Note>
          {state.hint}
          {shard?.reason && <p>{shard.reason}</p>}
        </Note>
      )}
      {job && (
        <div>
          <h3 className="text-xs font-medium text-muted-foreground">Current run</h3>
          <Jump onClick={() => go("runs", job.id)}>{job.id}</Jump>
        </div>
      )}
      <div className="grid gap-2">
        <h3 className="text-sm font-semibold">Shared resources</h3>
        {worker.resources?.length ? (
          <ul className="grid gap-1.5">
            {worker.resources.map((resource) => {
              const owner = data.workers.find((w) => w.jobId && w.resources?.includes(resource));
              return (
                <li
                  key={resource}
                  className="flex flex-wrap items-center justify-between gap-x-2 rounded-lg bg-muted/60 px-3 py-2 text-sm wrap-anywhere"
                >
                  <span className="min-w-0">{resource}</span>
                  <span className="text-xs text-muted-foreground">
                    {!owner
                      ? "Available"
                      : owner.id === worker.id
                        ? "Reserved here"
                        : "Reserved by " + owner.id}
                  </span>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No shared devices or accounts assigned.</p>
        )}
      </div>
      <FleetDesktop worker={worker} data={data} service={controls.service} />
      <FleetAgent key={worker.id} worker={worker} service={controls.service} now={data.now} />
      {ask &&
        allowed(
          controls,
          worker.quarantined ? "acknowledge" : worker.draining ? "enable" : "drain",
        ) && (
          <div className="border-t pt-4">
            {worker.quarantined ? (
              job && shard ? (
                <Button
                  className="min-h-11"
                  onClick={() =>
                    ask({
                      action: "acknowledge",
                      jobId: job.id,
                      index: shard.index,
                      expectedUpdatedAt: shard.updatedAt,
                      worker: worker.id,
                      recoveryId: worker.recoveryId,
                      confirmStopped: true,
                    })
                  }
                >
                  <ShieldCheck aria-hidden="true" />
                  Review hold
                </Button>
              ) : (
                <p className="text-sm">
                  Check the original assignment on the coordinator before releasing the hold.
                </p>
              )
            ) : (
              worker.targets.length > 0 && (
                <Button
                  className="min-h-11"
                  variant="outline"
                  disabled={worker.draining && pendingRelease(worker, data.now)}
                  onClick={() =>
                    ask({
                      action: worker.draining ? "enable" : "drain",
                      worker: worker.id,
                      expectedRevision: worker.controlRevision ?? 0,
                    })
                  }
                >
                  {worker.draining ? (
                    <>
                      <Play aria-hidden="true" />
                      Enable worker
                    </>
                  ) : (
                    <>
                      <Pause aria-hidden="true" />
                      Pause worker
                    </>
                  )}
                </Button>
              )
            )}
          </div>
        )}
    </>
  );
}

export function InvestigationDetails({
  issue,
  controls,
}: {
  issue: FleetIncident;
  controls: FleetControls;
}) {
  const { go, ask, data } = controls;
  const triage = issue.triage;
  const evidence = triage?.evidence;
  const run = evidence?.jobId ?? issue.lastJob;
  const source = data.jobs.find((j) => j.id === run);
  const linked = (id: string) => data.jobs.some((j) => j.id === id);
  return (
    <>
      <Title
        title={incidentTitle(issue)}
        state={incidentStates[issue.state]}
        sub={issue.target + " · Updated " + timeAgo(data.now, issue.updatedAt).toLowerCase()}
      />
      <Note>
        <strong>
          {triage
            ? triage.category === "assertion"
              ? "What happened"
              : diagnosis[triage.category]
            : issue.possibleFlake
              ? "Possible flake"
              : "Needs review"}
        </strong>
        <p>
          {triage?.summary ?? "Inspect the failed batch and compare it with the last clean run."}
        </p>
      </Note>
      {triage && (
        <div className="grid gap-1.5">
          <h3 className="text-sm font-semibold">Next step</h3>
          <p className="text-sm leading-5">{triage.nextAction}</p>
        </div>
      )}
      {ask &&
        (allowed(controls, "assign") ||
          (issue.state === "passing" && allowed(controls, "resolve"))) &&
        issue.state !== "resolved" && (
          <div className="flex flex-wrap gap-2">
            {issue.state === "passing" && allowed(controls, "resolve") && (
              <Button
                className="min-h-11"
                onClick={() => ask({ action: "review", incident: issue, decision: "resolve" })}
              >
                <Check aria-hidden="true" />
                Resolve
              </Button>
            )}
            {allowed(controls, "assign") && (
              <Button
                variant="outline"
                className="min-h-11"
                onClick={() => ask({ action: "review", incident: issue, decision: "assign" })}
              >
                <UserRound aria-hidden="true" />
                {issue.owner ? "Change owner" : "Assign owner"}
              </Button>
            )}
          </div>
        )}
      <Details
        items={[
          ["Owner", issue.owner ?? "Unassigned"],
          ["Affected tests", formatCount(issue.affected)],
          [
            "In latest run",
            triage && triage.affectedNow !== issue.affected
              ? formatCount(triage.affectedNow)
              : null,
          ],
          ["Occurrences", formatCount(issue.occurrences)],
          ["Reopened", triage?.recurrences ? plural(triage.recurrences, "time") : null],
          ["First seen", issue.firstJob],
        ]}
      />
      <div className="grid min-w-0 gap-1 border-t pt-4">
        <h3 className="text-sm font-semibold">Evidence</h3>
        {source &&
          source.prunedAt === undefined &&
          evidence?.caseHash &&
          controls.service?.inspect && (
            <InspectTest
              focus={{
                jobId: source.id,
                digest: source.digest,
                index: evidence.shard,
                caseHash: evidence.caseHash,
              }}
              read={controls.service.inspect}
            />
          )}
        {linked(run) ? (
          <div>
            <Jump onClick={() => go("runs", run)}>{run}</Jump>
          </div>
        ) : (
          <p className="text-sm wrap-anywhere">{run}</p>
        )}
        {evidence && (
          <p className="text-xs text-muted-foreground wrap-anywhere">
            {[
              "Batch " + evidence.shard,
              evidence.worker,
              evidence.step ? "Step " + evidence.step : null,
              evidence.line ? "Line " + evidence.line : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        {(
          [
            ["Earlier pass", triage?.baselineJob],
            ["Recovery", triage?.recoveredJob],
          ] as const
        ).map(
          ([label, id]) =>
            id &&
            (linked(id) ? (
              <div key={label}>
                <Jump onClick={() => go("runs", id)}>
                  {label} · {id}
                </Jump>
              </div>
            ) : (
              <p key={label} className="mt-2 text-sm wrap-anywhere">
                {label} · {id}
              </p>
            )),
        )}
        <details className="group mt-1 text-xs text-muted-foreground">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1.5 rounded-sm focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 group-open:rotate-90" aria-hidden="true" />
            Evidence identifiers
          </summary>
          <div className="grid gap-1 wrap-anywhere">
            Investigation<code className="select-all">{issue.id}</code>
            {evidence?.caseHash && (
              <>
                JUnit test<code className="select-all">{evidence.caseHash}</code>
              </>
            )}
          </div>
        </details>
      </div>
      {issue.state === "open" && (
        <p className="text-xs leading-5 text-muted-foreground">
          Resolution requires a clean run covering all affected tests.
        </p>
      )}
    </>
  );
}
