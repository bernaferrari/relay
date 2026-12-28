import { useEffect, useMemo, useRef, useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRootRoute, createRoute, createRouter, RouterProvider } from "@tanstack/react-router";
import { ChevronDown, LogOut, UserRound } from "lucide-react";
import { Popover, PopoverTrigger, PopoverContent } from "@relay/ui-react/components/popover";
import { Button } from "@relay/ui-react/components/button";
import { fleetWebClient, signOutOfFleet, type FleetSession } from "@relay/client/fleet-web";
import { FleetWorkspace } from "../routes/fleet-workspace";
import { parseFleetSelection } from "../routes/fleet-summary";
import { Brand, Theme } from "./brand";
import { WorkspaceSwitch, AccessSummary, AuditLog } from "./access-panel";
const roleName = {
  viewer: "Viewer",
  reviewer: "Reviewer",
  operator: "Operator",
  admin: "Administrator",
};

function WorkspaceHeader({
  session,
  signingOut,
}: {
  session: FleetSession;
  signingOut: { current: boolean };
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);

  const user = session.user!;
  const provider = session.providers.find((p) => p.id === user.provider);
  async function logout() {
    signingOut.current = true;
    setBusy(true);
    try {
      await signOutOfFleet(session.csrf!);
      location.replace("/");
    } catch {
      signingOut.current = false;
      setBusy(false);
      setError(true);
    }
  }
  return (
    <header className="relative z-10 border-b bg-card">
      <div className="mx-auto flex min-h-16 max-w-6xl items-center justify-between gap-2 px-[clamp(20px,3vw,40px)]">
        <div className="flex min-w-0 items-center gap-1.5 sm:gap-3">
          <span className="hidden sm:inline-flex">
            <Brand />
          </span>
          <img
            src="/relay-icon.png"
            width={32}
            height={32}
            alt="Relay"
            className="shrink-0 sm:hidden"
          />
          <span className="hidden text-muted-foreground sm:inline" aria-hidden="true">
            /
          </span>
          <WorkspaceSwitch session={session} />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <AuditLog session={session} />
          <Theme />
          <Popover>
            <PopoverTrigger
              render={
                <Button
                  variant="ghost"
                  className="min-h-11 gap-2"
                  aria-label={"Account · " + roleName[user.role]}
                />
              }
            >
              <span
                aria-hidden="true"
                className="grid size-7 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
              >
                <UserRound aria-hidden="true" />
              </span>
              <span className="hidden text-sm sm:block">{roleName[user.role]}</span>
              <ChevronDown aria-hidden="true" className="hidden sm:block" />
            </PopoverTrigger>
            <PopoverContent
              align="end"
              className="grid max-h-[80dvh] w-72 max-w-[calc(100vw-2.5rem)] gap-3 overflow-y-auto p-4 text-sm"
              aria-label="Fleet account"
            >
              <div>
                <p className="font-medium wrap-anywhere">{user.name}</p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {roleName[user.role]} · {provider?.label ?? "Local access"}
                </p>
              </div>
              <AccessSummary session={session} />
              {!session.local && (
                <Button
                  variant="outline"
                  disabled={busy}
                  className="min-h-11"
                  onClick={() => void logout()}
                >
                  <LogOut aria-hidden="true" />
                  {busy ? "Signing out…" : "Sign out"}
                </Button>
              )}
              {error && <p role="alert">Sign out failed. Check your connection and try again.</p>}
            </PopoverContent>
          </Popover>
        </div>
      </div>
    </header>
  );
}

export default function Dashboard({
  session,
  expire,
}: {
  session: FleetSession;
  expire: () => void;
}) {
  const signingOut = useRef(false);
  const [cache] = useState(() => new QueryClient());
  const router = useMemo(() => {
    const root = createRootRoute();
    const service = fleetWebClient(session, () => {
      if (!signingOut.current) expire();
    });
    const fleet = createRoute({
      getParentRoute: () => root,
      path: "/fleet",
      validateSearch: parseFleetSelection,
      component: Panel,
    });
    function Panel() {
      const selected = fleet.useSearch();
      const navigate = fleet.useNavigate();
      return (
        <FleetWorkspace
          service={service}
          selection={selected}
          go={(view, item, filter) => {
            void navigate({ search: { view, item, filter }, resetScroll: false });
          }}
        />
      );
    }
    return createRouter({ routeTree: root.addChildren([fleet]), defaultPreload: false });
  }, [session, expire]);
  useEffect(() => () => cache.clear(), [cache]);
  return (
    <QueryClientProvider client={cache}>
      <div className="flex h-full flex-col bg-background">
        <a href="#results" className="sr-only focus:not-sr-only focus:p-3">
          Skip to results
        </a>
        <WorkspaceHeader session={session} signingOut={signingOut} />
        <main id="results" tabIndex={-1} className="min-h-0 flex-1 overflow-y-auto outline-none">
          <RouterProvider router={router} />
        </main>
      </div>
    </QueryClientProvider>
  );
}
