import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ArrowUpRight, Check, ChevronDown, History, RefreshCw, Search } from "lucide-react";
import { Button, buttonVariants } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@relay/ui-react/components/dialog";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger,
} from "@relay/ui-react/components/popover";
import {
  fleetAudit,
  revokeFleetSessions,
  type FleetAuditEntry,
  type FleetSession,
} from "@relay/client/fleet-web";

export function WorkspaceSwitch({ session }: { session: FleetSession }) {
  const choices = session.workspaces?.filter(({ origin }) => {
    const url = URL.parse(origin);
    return url?.protocol === "https:" && url.origin === origin;
  });
  if (!choices || choices.length < 2)
    return (
      <span className="truncate text-sm font-medium" title={session.workspace}>
        {session.workspace}
      </span>
    );
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button
            variant="ghost"
            aria-label={"Switch workspace · " + session.workspace}
            className="min-h-11 min-w-0 shrink"
          />
        }
      >
        <span className="truncate">{session.workspace}</span>
        <ChevronDown aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="Workspaces"
        className="max-h-[70dvh] w-80 max-w-[calc(100vw-2rem)] gap-1 overflow-y-auto"
      >
        <PopoverTitle className="px-2 pt-1 pb-2">Workspaces</PopoverTitle>
        {choices.map(({ origin, workspace }) => {
          const current = workspace === session.workspace;
          const name = (
            <span className="grid min-w-0 flex-1 gap-0.5 text-left">
              <span className="truncate">{workspace}</span>
              <span className="truncate text-xs font-normal text-muted-foreground">
                {new URL(origin).host}
              </span>
            </span>
          );
          return current ? (
            <div
              key={origin}
              className="flex min-w-0 items-center gap-2 rounded-lg bg-muted px-2.5 py-2 font-medium"
              aria-current="page"
            >
              {name}
              <Check className="size-4 shrink-0" aria-label="Current workspace" />
            </div>
          ) : (
            <a
              key={origin}
              className={buttonVariants({
                variant: "ghost",
                className: "h-auto min-h-11 w-full min-w-0 py-2",
              })}
              href={origin}
              referrerPolicy="no-referrer"
            >
              {name}
              <ArrowUpRight aria-hidden="true" />
            </a>
          );
        })}
        <p className="mt-1 border-t px-2 pt-3 pb-1 text-xs leading-5 text-muted-foreground">
          Each workspace checks access separately.
        </p>
      </PopoverContent>
    </Popover>
  );
}

const permissions: Record<string, string> = {
  events: "Read run activity",
  investigate: "Inspect failures",
  assign: "Assign owners",
  resolve: "Resolve investigations",
  rerun: "Rerun tests",
  cancel: "Cancel runs",
  drain: "Pause workers",
  enable: "Enable workers",
  acknowledge: "Release holds",
  audit: "Read the audit log",
  revoke: "Revoke sessions",
  media: "View evidence",
  configure: "Configure workers",
  desktop: "Open desktop gateways",
};
export function AccessSummary({ session }: { session: FleetSession }) {
  const grants = session.permissions?.filter((name) => Object.hasOwn(permissions, name)) ?? [];
  return grants.length ? (
    <details className="border-t pt-1">
      <summary className="flex min-h-11 cursor-pointer items-center justify-between rounded-sm font-medium focus-visible:ring-2 focus-visible:ring-ring in-open:[&>svg]:rotate-180">
        Your permissions
        <ChevronDown aria-hidden="true" className="size-4 text-muted-foreground" />
      </summary>
      <ul className="grid gap-1.5 text-sm text-muted-foreground">
        {["View results", ...grants.map((p) => permissions[p]!)].map((label) => (
          <li className="flex items-center gap-2" key={label}>
            <Check className="size-3.5 shrink-0" aria-hidden="true" />
            {label}
          </li>
        ))}
      </ul>
    </details>
  ) : (
    <p className="border-t pt-3 text-sm text-muted-foreground">Read-only access to this fleet.</p>
  );
}

const actionNames: Record<string, string> = {
  login: "Sign in",
  logout: "Sign out",
  assign: "Assign owner",
  resolve: "Resolve investigation",
  rerun: "Rerun tests",
  cancel: "Cancel run",
  drain: "Pause worker",
  enable: "Enable worker",
  acknowledge: "Release hold",
  audit: "Read audit log",
  revoke: "Revoke sessions",
  media: "View evidence",
  configure: "Configure worker",
  desktop: "Open desktop gateway",
  invite: "Pair worker",
  investigate: "Inspect failure",
};
const outcomes = { allowed: "Allowed", denied: "Denied", failed: "Failed" };
const time = new Intl.DateTimeFormat("en-GB", {
  timeZone: "UTC",
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});
const shortActor = (actor: string) =>
  actor.startsWith("oidc-")
    ? "Account " + actor.slice(5, 15)
    : actor === "local"
      ? "Local access"
      : actor;

function RevokeSessions({
  actor,
  csrf,
  done,
}: {
  actor: string;
  csrf: string;
  done: (count: number) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function submit() {
    if (busy) return;
    setBusy(true);
    try {
      const { revoked } = await revokeFleetSessions(csrf, actor);
      setOpen(false);
      done(revoked);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (!busy) {
          setOpen(value);
          setFailed(false);
        }
      }}
    >
      <DialogTrigger render={<Button variant="outline" className="min-h-11" />}>
        Revoke sessions
      </DialogTrigger>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto p-5 shadow-xl sm:max-w-md"
        showCloseButton={!busy}
      >
        <DialogTitle className="pr-6">Revoke all sessions?</DialogTitle>
        <DialogDescription>
          This signs {shortActor(actor)} out of this workspace on every device. They can sign back
          in if they still have access.
        </DialogDescription>
        <code className="min-w-0 text-xs break-all text-muted-foreground select-all">{actor}</code>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            Couldn’t verify the change. Close and refresh the audit log before trying again.
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <DialogClose render={<Button className="min-h-11" variant="outline" disabled={busy} />}>
            {failed ? "Close" : "Cancel"}
          </DialogClose>
          <Button
            variant="destructive"
            className="min-h-11"
            disabled={busy || failed}
            onClick={() => void submit()}
          >
            {busy ? "Revoking…" : "Revoke all sessions"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function AuditRow({
  entry,
  session,
  search,
  done,
}: {
  entry: FleetAuditEntry;
  session: FleetSession;
  search: (q: string) => void;
  done: (count: number) => void;
}) {
  const { actor, provider, resource, jobId, outcome, action, self } = entry;
  const name = actor ? (self ? "You" : shortActor(actor)) : "Unknown account";
  const providerName =
    session.providers.find((p) => p.id === provider)?.label ??
    (provider === "local" ? undefined : provider);
  const subject = [name, providerName, resource && shortActor(resource)]
    .filter(Boolean)
    .join(" · ");
  const date = new Date(entry.at);
  return (
    <li className="min-w-0">
      <details className="group">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md py-3 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium wrap-anywhere">
                {Object.hasOwn(actionNames, action) ? actionNames[action] : action}
              </span>
              <span className="inline-flex items-center gap-1.5 text-xs">
                <span
                  aria-hidden="true"
                  className={
                    "size-1.5 rounded-full " +
                    (outcome === "allowed"
                      ? "bg-success"
                      : outcome === "denied"
                        ? "bg-warning"
                        : "bg-destructive")
                  }
                />
                {outcomes[outcome]}
              </span>
            </div>
            <div className="mt-1 flex min-w-0 flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
              <span className="min-w-0 flex-auto truncate" title={subject}>
                {subject}
              </span>
              <time
                className="shrink-0 tabular-nums"
                dateTime={date.toISOString()}
                title={date.toISOString()}
              >
                {time.format(date)} UTC
              </time>
            </div>
          </div>
          <ChevronDown
            aria-hidden="true"
            className="size-4 shrink-0 text-muted-foreground group-open:rotate-180"
          />
        </summary>
        <div className="grid min-w-0 gap-3 pb-4">
          <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs">
            {[
              ["Event", String(entry.id)],
              ["Account", actor],
              ["Resource", resource],
              ["Run", jobId],
            ].map(
              ([key, value]) =>
                value && (
                  <div className="contents" key={key}>
                    <dt className="text-muted-foreground">{key}</dt>
                    <dd className="font-mono break-all select-all">{value}</dd>
                  </div>
                ),
            )}
          </dl>
          {actor && (
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="soft" className="min-h-11" onClick={() => search(actor)}>
                Filter by account
              </Button>
              {!self &&
                actor.startsWith("oidc-") &&
                session.csrf &&
                session.permissions?.includes("revoke") && (
                  <RevokeSessions actor={actor} csrf={session.csrf} done={done} />
                )}
            </div>
          )}
        </div>
      </details>
    </li>
  );
}

function AuditHistory({ session }: { session: FleetSession }) {
  const [search, setSearch] = useState("");
  const [q, setQuery] = useState("");
  const [outcome, setOutcome] = useState("");
  const [notice, setNotice] = useState("");
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 220);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = 0;
    setNotice("");
  }, [q, outcome]);
  const result = useInfiniteQuery({
    queryKey: ["fleet", "audit", session.workspace, q, outcome],
    initialPageParam: undefined as number | undefined,
    queryFn: ({ pageParam }) => fleetAudit({ q, outcome, before: pageParam }),
    getNextPageParam: (p) => p.next,
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const rows = result.data?.pages.flatMap((p) => p.entries) ?? [];
  const pending = search.trim() !== q;
  function done(count: number) {
    setNotice(
      count === 0
        ? "No active sessions for this account."
        : count === 1
          ? "One session revoked."
          : count + " sessions revoked.",
    );
    void result.refetch();
  }
  return (
    <>
      <div className="grid min-w-0 gap-2 border-b px-4 pb-3 sm:px-6">
        <div className="flex min-w-0 items-center gap-2">
          <div className="relative min-w-0 flex-1">
            <Search
              className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
              aria-hidden="true"
            />
            <Input
              className="h-11 pl-9 text-base md:text-sm"
              type="search"
              value={search}
              maxLength={128}
              autoComplete="off"
              aria-label="Search audit log"
              placeholder="Search the audit log"
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
          <Button
            variant="outline"
            size="icon"
            className="size-11"
            aria-label="Refresh audit log"
            title="Refresh audit log"
            disabled={pending || result.isFetching}
            onClick={() => void result.refetch()}
          >
            <RefreshCw
              aria-hidden="true"
              className={result.isFetching ? "motion-safe:animate-spin" : ""}
            />
          </Button>
        </div>
        <div className="flex flex-wrap gap-1" role="group" aria-label="Filter by outcome">
          {Object.entries({ "": "All", ...outcomes }).map(([key, label]) => (
            <Button
              key={key}
              variant="ghost"
              className="min-h-11"
              size="xs"
              aria-pressed={outcome === key}
              onClick={() => setOutcome(key)}
            >
              {label}
            </Button>
          ))}
        </div>
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
      </div>
      <div
        className="min-h-0 min-w-0 flex-1 overflow-y-auto px-4 pb-4 sm:px-6"
        ref={list}
        role="region"
        aria-label="Audit entries"
        aria-busy={pending || result.isFetching}
        tabIndex={0}
      >
        {result.isError && (
          <p role="alert" className="pt-4 text-sm">
            Couldn’t load recent activity. Check your access and refresh the log.
          </p>
        )}
        {result.isPending || pending ? (
          <p role="status" className="py-6 text-sm text-muted-foreground">
            Looking up activity…
          </p>
        ) : !rows.length && !result.isError ? (
          <div className="grid justify-items-start gap-3 py-6">
            <p className="text-sm text-muted-foreground">
              {q || outcome ? "No matching activity." : "No activity recorded yet."}
            </p>
            {!!(q || outcome) && (
              <Button
                variant="outline"
                className="min-h-11"
                onClick={() => {
                  setSearch("");
                  setOutcome("");
                }}
              >
                Clear filters
              </Button>
            )}
          </div>
        ) : (
          <ol className="min-w-0 divide-y">
            {rows.map((entry) => (
              <AuditRow
                key={entry.id}
                entry={entry}
                session={session}
                search={setSearch}
                done={done}
              />
            ))}
          </ol>
        )}
        {!pending && result.hasNextPage && (
          <Button
            className="mt-2 min-h-11 w-full"
            variant="outline"
            disabled={result.isFetching}
            onClick={() => void result.fetchNextPage()}
          >
            {result.isFetchingNextPage ? "Loading…" : "Show older activity"}
          </Button>
        )}
      </div>
    </>
  );
}

export function AuditLog({ session }: { session: FleetSession }) {
  if (!session.permissions?.includes("audit")) return null;
  return (
    <Dialog>
      <DialogTrigger
        render={
          <Button variant="ghost" className="min-h-11" aria-label="Audit log" title="Audit log" />
        }
      >
        <History aria-hidden="true" />
        <span className="hidden sm:inline">Audit log</span>
      </DialogTrigger>
      <DialogContent className="flex max-h-[90dvh] min-w-0 flex-col gap-3 overflow-y-auto p-0 data-nested-dialog-open:blur-xs sm:max-w-2xl">
        <div className="grid gap-2 px-4 pt-5 pr-12 sm:px-6 sm:pr-12">
          <DialogTitle>Audit log</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {session.workspace} ·{" "}
            {session.persistent ? "Saved on the gateway" : "Cleared when the gateway restarts"}
          </DialogDescription>
        </div>
        <AuditHistory session={session} />
      </DialogContent>
    </Dialog>
  );
}
