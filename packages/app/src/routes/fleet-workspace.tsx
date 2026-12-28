import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  Calculator,
  ChevronRight,
  CircleAlert,
  Monitor,
  RefreshCw,
  Search,
  ScanSearch,
  Server,
  WifiOff,
} from "lucide-react";
import { fleetAllowed, type FleetStatus } from "@relay/protocol/fleet";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import { Skeleton } from "@relay/ui-react/components/skeleton";
import { LibraryPage, PageHeader } from "../components/page-layout";
import type { FleetService } from "../data/fleet-service";
import { FleetCapacity } from "./fleet-capacity";
import { FleetConfirm, type FleetIntent } from "./fleet-confirm";
import {
  FleetState,
  InvestigationDetails,
  RunDetails,
  WorkerDetails,
  RunBar,
  type FleetControls,
} from "./fleet-details";
import {
  activeJob,
  formatCount,
  incidentStates,
  incidentTitle,
  jobCounts,
  jobStates,
  orderIncidents,
  runTitle,
  plural,
  summarize,
  timeAgo,
  workerState,
  type FleetSelection,
  type FleetView,
  type FleetFilter,
  type State,
} from "./fleet-summary";

const queryKey = ["fleet", "status"] as const;
const sections = [
  ["runs", "Runs", Activity],
  ["workers", "Workers", Server],
  ["investigations", "Investigations", ScanSearch],
  ["capacity", "Capacity", Calculator],
] as const;
type Section = Exclude<FleetView, "capacity">;
type Row = {
  id: string;
  title: string;
  description: string;
  state: State;
  terms: string;
  filter: boolean;
  online?: boolean;
  queued?: boolean;
  extra?: ReactNode;
  detail: ReactNode;
};
const names = {
  runs: {
    label: "runs",
    filter: "Active",
    empty: "No runs yet",
    hint: "Submit a plan or start the scheduler to see the first run here.",
  },
  workers: {
    label: "workers",
    filter: "On hold",
    empty: "No workers enrolled",
    hint: "Add workers to the coordinator before scheduling a run.",
  },
  investigations: {
    label: "investigations",
    filter: "Open",
    empty: "No investigations",
    hint: "Failures and interrupted runs will appear here with suggestions for review.",
  },
};

function rowsFor(section: Section, controls: FleetControls): Row[] {
  const { data } = controls;
  const { jobs, workers, incidents, now } = data;
  if (section === "workers")
    return workers.map((worker) => {
      const state = workerState(worker, workers);
      const current = worker.jobId
        ? worker.jobId + " · Batch " + worker.index
        : timeAgo(now, worker.seenAt);
      return {
        id: worker.id,
        title: worker.id,
        state,
        description: [worker.targets.join(", "), current].filter(Boolean).join(" · "),
        terms: [worker.jobId, ...(worker.resources ?? [])].join(" "),
        filter: !!worker.quarantined,
        online: worker.online,
        detail: <WorkerDetails controls={controls} worker={worker} />,
      };
    });
  if (section === "investigations")
    return orderIncidents(incidents).map((issue) => {
      const triage = issue.triage;
      return {
        id: issue.id,
        title: incidentTitle(issue),
        state: incidentStates[issue.state],
        filter: issue.state === "open",
        terms: [
          issue.owner,
          issue.kind,
          issue.firstJob,
          issue.lastJob,
          triage?.category,
          triage?.evidence.worker,
          triage?.evidence.jobId,
        ].join(" "),
        description: [
          issue.target,
          plural(issue.affected, "test"),
          issue.owner ?? "Unassigned",
        ].join(" · "),
        extra: (
          <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
            {issue.state === "open" && triage?.priority === "high" && (
              <span className="font-medium text-warning-foreground">High priority ·</span>
            )}
            <span>
              {plural(issue.occurrences, "occurrence")} · {timeAgo(now, issue.updatedAt)}
            </span>
          </div>
        ),
        detail: <InvestigationDetails issue={issue} controls={controls} />,
      };
    });
  return jobs.map((job) => {
    const { reported } = jobCounts(job);
    return {
      id: job.id,
      title: runTitle(job),
      state: jobStates[job.status],
      filter: activeJob(job),
      queued: activeJob(job) && job.shards.some((s) => s.state === "queued"),
      terms: [job.schedule?.name, ...job.shards.map((s) => s.worker)].join(" "),
      description: [job.target, plural(job.tests, "test"), timeAgo(now, job.createdAt)].join(" · "),
      extra: activeJob(job) ? (
        <div className="flex items-center gap-3">
          <div className="min-w-0 flex-1">
            <RunBar job={job} />
          </div>
          <span className="text-xs text-muted-foreground tabular-nums">
            {formatCount(reported)} reported
          </span>
        </div>
      ) : null,
      detail: <RunDetails job={job} controls={controls} />,
    };
  });
}

function Overview({ data, go }: Pick<FleetControls, "data" | "go">) {
  const { ready, held, queued, open, online } = summarize(data);
  const metrics = [
    {
      label: "Workers online",
      filter: "online",
      count: online,
      unit: " / " + data.workers.length,
      view: "workers",
    },
    { label: "Ready for work", filter: "ready", count: ready, view: "workers" },
    { label: "Tests queued", filter: "queued", count: queued, view: "runs" },
    { label: "Open investigations", filter: "open", count: open, view: "investigations" },
  ] as const;
  return (
    <>
      <div className="grid min-w-0 grid-cols-2 overflow-hidden rounded-xl border bg-card @2xl:grid-cols-4">
        {metrics.map((item, i) => (
          <button
            key={item.label}
            type="button"
            onClick={() => go(item.view, undefined, item.filter)}
            className={
              "group grid min-w-0 gap-1.5 px-4 py-4 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5 " +
              (i % 2 ? "border-l " : "") +
              (i >= 2 ? "border-t @2xl:border-t-0 " : "") +
              (i === 2 ? "@2xl:border-l" : "")
            }
          >
            <span className="flex items-center justify-between gap-1 text-xs font-medium text-muted-foreground">
              {item.label}
              <ChevronRight
                className="size-3.5 shrink-0 opacity-60 group-hover:opacity-100"
                aria-hidden="true"
              />
            </span>
            <span className="text-2xl leading-7 font-semibold tracking-tight tabular-nums">
              {formatCount(item.count)}
              {"unit" in item && (
                <span className="text-base font-medium text-muted-foreground">{item.unit}</span>
              )}
            </span>
          </button>
        ))}
      </div>
      {held.length > 0 && (
        <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-warning/40 bg-warning/5 px-4 py-2.5">
          <CircleAlert className="size-4 shrink-0 text-warning-foreground" aria-hidden="true" />
          <div className="min-w-44 flex-1 text-sm leading-5">
            <strong className="font-semibold">{plural(held.length, "worker")} on hold.</strong>{" "}
            Check the last action before releasing shared devices.
          </div>
          <Button variant="ghost" className="min-h-11" onClick={() => go("workers", held[0]!.id)}>
            Review hold
            <ArrowRight aria-hidden="true" />
          </Button>
        </div>
      )}
    </>
  );
}

const filterLabels = { online: "Online", ready: "Ready", queued: "Queued", open: "Open" };
function matchesFilter(row: Row, filter: FleetFilter) {
  switch (filter) {
    case "online":
      return row.online;
    case "ready":
      return row.state.label === "Ready";
    case "queued":
      return row.queued;
    case "open":
      return row.filter;
  }
}
function FleetBrowser({
  section,
  controls,
  filter,
  item,
}: {
  filter?: FleetFilter;
  section: Section;
  controls: FleetControls;
  item?: string;
}) {
  const { go } = controls;
  const [query, setQuery] = useState("");
  const [filtered, setFiltered] = useState(false);
  const [limit, setLimit] = useState(15);
  const detail = useRef<HTMLElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const words = query.trim().toLowerCase().split(/\s+/);
  const rows = rowsFor(section, controls);
  const matches = rows.filter(
    (r) =>
      (filter ? matchesFilter(r, filter) : !filtered || r.filter) &&
      words.every((w) =>
        [r.title, r.id, r.description, r.state.label, r.terms].join(" ").toLowerCase().includes(w),
      ),
  );
  const chosen = item ? rows.find((row) => row.id === item) : matches[0];
  const title = names[section];
  const clear = () => {
    setFiltered(false);
    setQuery("");
    setLimit(15);
    if (item || filter) go(section);
  };
  const last = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (item && last.current !== item) {
      detail.current?.focus({ preventScroll: true });
      if (detail.current && detail.current.getBoundingClientRect().top < 0)
        detail.current.scrollIntoView({ block: "start" });
    } else if (!item && last.current) search.current?.focus({ preventScroll: true });
    last.current = item;
  }, [item]);
  const pick = (id: string) => go(section, id, filter);
  const pinned = chosen && !matches.slice(0, limit).some((row) => row.id === chosen.id);
  const visible = matches.slice(0, limit);
  return (
    <div className="grid min-w-0 items-start gap-5 @min-[44rem]:grid-cols-[minmax(0,0.88fr)_minmax(340px,1fr)]">
      <section
        className={(item ? "hidden @min-[44rem]:grid" : "grid") + " min-w-0 gap-3"}
        aria-label={"Fleet " + title.label}
      >
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-36 flex-1">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              ref={search}
              className="h-11 pl-9 text-base md:text-sm"
              type="search"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(e) => {
                setQuery(e.currentTarget.value);
                setLimit(15);
                if (item) go(section, undefined, filter);
              }}
              placeholder={"Search " + title.label}
              aria-label={"Search " + title.label}
            />
          </div>
          <Button
            variant={filter || filtered ? "secondary" : "outline"}
            aria-pressed={!!filter || filtered}
            className="min-h-11"
            onClick={() => {
              if (filter) {
                clear();
                return;
              }
              setFiltered(!filtered);
              setLimit(15);
              if (item) go(section);
            }}
          >
            {filter ? filterLabels[filter] : title.filter}
          </Button>
        </div>
        {pinned && (
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
            Selection is outside this list.
            <Button variant="link" onClick={clear}>
              Reset
            </Button>
          </div>
        )}
        {visible.length ? (
          <ul className="min-w-0 divide-y overflow-hidden rounded-xl border bg-card">
            {visible.map((row) => (
              <li key={row.id}>
                <button
                  type="button"
                  aria-current={chosen?.id === row.id ? "true" : undefined}
                  onClick={() => pick(row.id)}
                  className="grid w-full min-w-0 gap-1.5 px-4 py-4 text-left outline-none hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @min-[44rem]:aria-current:bg-primary/5"
                >
                  <span className="flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1">
                    <span
                      className="min-w-28 flex-1 truncate text-sm font-semibold"
                      title={section === "runs" ? row.id : row.title}
                    >
                      {row.title}
                    </span>
                    <FleetState state={row.state} />
                  </span>
                  <span className="truncate text-xs text-muted-foreground">{row.description}</span>
                  {row.extra}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <div className="grid justify-items-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center text-sm">
            <Monitor className="mb-1 size-5 text-muted-foreground" aria-hidden="true" />
            <strong>{rows.length ? "No matches" : title.empty}</strong>
            {rows.length ? (
              <Button variant="link" className="min-h-11" onClick={clear}>
                Clear filters
              </Button>
            ) : (
              <p className="text-muted-foreground">{title.hint}</p>
            )}
          </div>
        )}
        {limit < matches.length && (
          <Button className="min-h-11" variant="outline" onClick={() => setLimit((n) => n + 15)}>
            Show more · {matches.length - limit} remaining
          </Button>
        )}
      </section>
      {(chosen || item) && (
        <section
          aria-label="Selection details"
          ref={detail}
          tabIndex={-1}
          className={
            (item ? "grid" : "hidden @min-[44rem]:grid") +
            " min-w-0 gap-5 rounded-xl border bg-card p-5 outline-none"
          }
        >
          {item && (
            <Button
              variant="ghost"
              className="-ml-2 min-h-11 justify-self-start @min-[44rem]:hidden"
              onClick={() => go(section, undefined, filter)}
            >
              <ArrowLeft aria-hidden="true" />
              All {title.label}
            </Button>
          )}
          {chosen ? (
            <div className="contents" key={chosen.id}>
              {chosen.detail}
            </div>
          ) : (
            <div className="grid justify-items-start gap-3">
              <p className="text-sm">This selection is no longer in the latest fleet snapshot.</p>
              <Button variant="outline" onClick={clear}>
                Return to list
              </Button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}

export function FleetWorkspace({
  service,
  selection,
  go,
}: {
  service: FleetService;
  selection: FleetSelection;
  go: FleetControls["go"];
}) {
  const client = useQueryClient();
  const [request, setRequest] = useState<FleetIntent>();
  const [notice, setNotice] = useState("");
  const [expired, setExpired] = useState(false);
  const [streaming, setStreaming] = useState(false);
  useEffect(
    () =>
      service.subscribe?.(
        (update) => {
          setStreaming(true);
          client.setQueryData<FleetStatus>(queryKey, (previous) =>
            previous &&
            previous.mode !== "unconfigured" &&
            update.mode !== "unconfigured" &&
            previous.snapshot.now > update.snapshot.now
              ? previous
              : update,
          );
        },
        () => {
          setStreaming(false);
          void client.invalidateQueries({ queryKey });
        },
      ),
    [client, service],
  );
  const query = useQuery({
    queryKey,
    queryFn: () => service.status(),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: true,
    refetchInterval: (q) =>
      q.state.data?.mode === "unconfigured" ? false : streaming ? 15000 : 5000,
  });
  const { data: status, dataUpdatedAt } = query;
  const data = status && status.mode !== "unconfigured" ? status.snapshot : undefined;
  const connected = !!data && !query.isError && !expired;
  const canManage = connected && status?.mode === "operator";
  const role = canManage ? (service.webRole ?? "admin") : "viewer";
  const view = selection.view ?? "runs";
  const stale = !!data && !connected;
  useEffect(() => {
    if (!dataUpdatedAt) return;
    setExpired(false);
    const timer = setTimeout(
      () => setExpired(true),
      Math.max(0, 20000 - (Date.now() - dataUpdatedAt)),
    );
    const check = () => {
      if (Date.now() - dataUpdatedAt > 20000) setExpired(true);
    };
    document.addEventListener("visibilitychange", check);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", check);
    };
  }, [dataUpdatedAt]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 5500);
    return () => clearTimeout(timer);
  }, [notice]);
  async function settled(message?: string, jobId?: string) {
    await Promise.all([
      query.refetch(),
      client.invalidateQueries({ queryKey: ["fleet", "events"] }),
    ]);
    setNotice(message ?? "");
    if (jobId) go("runs", jobId);
  }
  const controls = data
    ? {
        data,
        go,
        role,
        cases: connected ? service.cases : undefined,
        ask: canManage ? setRequest : undefined,
        service: canManage ? service : undefined,
      }
    : undefined;
  return (
    <LibraryPage
      className={
        data
          ? "@container min-w-0 [&_[data-slot=page-title-row]>div:first-child]:min-w-16"
          : "@container min-w-0"
      }
    >
      <PageHeader
        title="Fleet"
        crumbs={service.webRole ? undefined : [{ label: "Devices", to: "/devices" }]}
        description={
          status?.mode === "unconfigured"
            ? "Plan your test runs before connecting a worker."
            : undefined
        }
        actions={
          <>
            {data && (
              <span className="mr-1 flex items-center gap-2 text-xs text-muted-foreground tabular-nums">
                <span
                  className={"size-2 rounded-full " + (connected ? "bg-success" : "bg-warning")}
                  aria-hidden="true"
                />
                {connected ? "Live" : "Last known"}
                <span className="hidden @sm:inline">
                  · {new Date(data.now).toISOString().slice(11, 19)} UTC
                </span>
                {status?.mode === "viewer" && " · Read only"}
              </span>
            )}
            <Button
              className="size-11"
              variant="outline"
              size="icon"
              aria-label="Refresh fleet"
              title="Refresh fleet"
              aria-disabled={query.isFetching}
              onClick={() => {
                if (!query.isFetching) void query.refetch();
              }}
            >
              <RefreshCw
                aria-hidden="true"
                className={query.isFetching ? "motion-safe:animate-spin" : ""}
              />
            </Button>
          </>
        }
      />
      {query.isPending && (
        <div role="status" className="grid gap-5">
          <span className="sr-only">Connecting to fleet…</span>
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-72 w-full" />
        </div>
      )}
      {(query.isError || stale) && (
        <div
          role="alert"
          className="mb-5 flex items-start gap-3 rounded-xl border bg-muted/40 p-4 text-sm leading-5"
        >
          <WifiOff aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          <div>
            <strong className="font-semibold">Fleet status unavailable</strong>
            <p className="mt-1 text-muted-foreground">
              {data
                ? "These are the last known results. Controls are unavailable until Relay reconnects."
                : "Check the local server, coordinator and fleet access for this project, then refresh."}
            </p>
          </div>
        </div>
      )}
      {notice && (
        <p className="mb-4 rounded-lg bg-muted px-4 py-3 text-sm" role="status">
          {notice}
        </p>
      )}
      {data && controls ? (
        <>
          <div className={selection.item ? "hidden @min-[44rem]:block" : ""}>
            <Overview data={data} go={go} />
          </div>
          <nav className="my-5 flex flex-wrap gap-x-4 border-b sm:gap-x-6" aria-label="Fleet views">
            {sections.map(([id, label, Icon]) => (
              <Link
                key={id}
                to="/fleet"
                search={{ view: id }}
                aria-current={view === id ? "page" : undefined}
                className={
                  "inline-flex min-h-11 items-center gap-1.5 border-b-2 text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring " +
                  (id === view
                    ? "border-foreground text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground")
                }
              >
                <Icon aria-hidden="true" className="hidden size-4 @lg:block" />
                {label}
              </Link>
            ))}
          </nav>
          {view === "capacity" ? (
            <FleetCapacity unconfigured={false} workers={data.workers} connected={connected} />
          ) : (
            <FleetBrowser
              key={view + (selection.filter ?? "")}
              filter={selection.filter}
              item={selection.item}
              controls={controls}
              section={view}
            />
          )}
        </>
      ) : (
        !query.isPending && <FleetCapacity unconfigured={status?.mode === "unconfigured"} />
      )}
      {request && (
        <FleetConfirm
          request={request}
          allowed={canManage && fleetAllowed(role, request.action)}
          snapshot={data}
          service={service}
          settled={settled}
          close={() => setRequest(undefined)}
        />
      )}
    </LibraryPage>
  );
}
