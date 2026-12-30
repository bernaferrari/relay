import { BrowserSignIns } from "./browser-sign-ins";
import { browserReadinessProblem, setupDestination } from "./browser-environment-model";
import { useBrowserEnvironment } from "./use-browser-environment";
/** @jsxImportSource react */
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogDescription,
} from "@relay/ui-react/components/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@relay/ui-react/components/dropdown-menu";
import { FieldError } from "@relay/ui-react/components/field";
import { Button } from "@relay/ui-react/components/button";
import { Link, getRouteApi } from "@tanstack/react-router";
import { ChevronLeft, MoreHorizontal, RotateCcw } from "lucide-react";
import { useState } from "react";
import { LibraryPage } from "../components/page-layout";
import { EmptyState, RecoveryState } from "../components/product-patterns";
import { BrowserLaneTabs } from "../components/browser-lane-tabs";
import { PageLoading } from "./recording-shared";
import { productLinkClassName } from "../lib/class-names";
import { tintFor } from "./browsers-side-by-side";

const routeApi = getRouteApi("/environments/$profileId");

function displayHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export function EnvironmentPage() {
  const { profileId } = routeApi.useParams();
  const [removeOpen, setRemoveOpen] = useState(false);
  const environment = useBrowserEnvironment(profileId);

  const openError =
    environment.open.error ?? environment.openExternal.error ?? environment.openLane.error;
  const readiness = environment.readiness;
  const checkAgain = (
    <Button
      variant="ghost"
      size="sm"
      onClick={() => void readiness.refetch()}
      disabled={readiness.isFetching}
    >
      <RotateCcw aria-hidden="true" />
      {readiness.isFetching ? "Checking…" : "Check again"}
    </Button>
  );

  return (
    <LibraryPage>
      {environment.spaces.isPending ? <PageLoading label="Loading browser…" /> : null}
      {environment.spaces.error ? (
        <RecoveryState
          layout="centered"
          title="This browser is unavailable"
          detail="Reconnect Relay, then try again."
          action={
            <Button variant="outline" onClick={() => void environment.spaces.refetch()}>
              <RotateCcw aria-hidden="true" /> Try again
            </Button>
          }
        />
      ) : null}
      {!environment.spaces.isPending && !environment.spaces.error && !environment.space ? (
        <EmptyState
          title="Browser not found"
          detail="It may have been removed from this workspace."
          action={
            <Link className={productLinkClassName} to="/devices">
              Back to devices
            </Link>
          }
        />
      ) : null}
      {environment.space ? (
        <>
          <Link
            to="/devices"
            className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ChevronLeft className="size-4" aria-hidden="true" /> Devices
          </Link>
          <header className="mt-3 mb-6 flex flex-wrap items-center justify-between gap-4">
            <div className="flex min-w-0 items-center gap-4">
              <span
                aria-hidden="true"
                className={`grid size-12 shrink-0 place-items-center rounded-xl text-lg font-semibold ${tintFor(displayHost(environment.space.startUrl))}`}
              >
                {displayHost(environment.space.startUrl)
                  .replace(/^www\./u, "")
                  .charAt(0)
                  .toUpperCase() || "?"}
              </span>
              <div className="grid min-w-0 gap-0.5">
                <h1 className="truncate font-display text-3xl leading-9 font-semibold tracking-tight">
                  {environment.space.name}
                </h1>
                <p className="truncate text-sm text-muted-foreground">
                  {displayHost(environment.space.startUrl)}
                  {environment.space.environment?.locale
                    ? ` · ${environment.space.environment.locale}`
                    : ""}
                </p>
              </div>
            </div>
            {
              <div className="flex items-center gap-2">
                {environment.continuation ? (
                  <Button
                    variant="ghost"
                    nativeButton={false}
                    render={<Link {...setupDestination(environment.continuation)} />}
                  >
                    {environment.continuation.kind === "run-setup"
                      ? "Back to test"
                      : "Back to recording"}
                  </Button>
                ) : null}
                <Button
                  variant="default"
                  onClick={() => environment.open.mutate()}
                  disabled={environment.open.isPending}
                >
                  {environment.open.isPending ? "Opening…" : "Open browser"}
                </Button>
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button variant="ghost" disabled={environment.openExternal.isPending} />
                    }
                  >
                    <MoreHorizontal aria-hidden="true" /> More
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" sideOffset={6}>
                    <DropdownMenuItem
                      onClick={() => environment.openExternal.mutate()}
                      disabled={environment.openExternal.isPending}
                    >
                      {environment.openExternal.isPending
                        ? "Opening…"
                        : "Open in a separate window"}
                    </DropdownMenuItem>
                    <DropdownMenuItem variant="destructive" onClick={() => setRemoveOpen(true)}>
                      Remove
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            }
          </header>
          {openError ? (
            <FieldError>
              {openError instanceof Error
                ? openError.message
                : "Relay could not open this browser."}
            </FieldError>
          ) : null}
          {readiness.error ? (
            <RecoveryState
              className="mt-2"
              title="Relay could not check this browser"
              detail="Open it anyway, or check again."
              action={checkAgain}
            />
          ) : null}
          {readiness.data && !readiness.data.target.ok ? (
            <RecoveryState
              className="mt-2"
              title="This browser needs attention"
              detail={browserReadinessProblem(readiness.data.target.checks)}
              action={checkAgain}
            />
          ) : null}

          <BrowserLaneTabs
            lanes={environment.lanes.data ?? []}
            targetId={environment.space.id}
            disabled={environment.openLane.isPending}
            onOpen={(tab) => environment.openLane.mutate(tab.laneId)}
          />

          <BrowserSignIns
            key={profileId}
            profileId={profileId}
            spaces={environment.spaces.data ?? []}
            onOpenBrowser={() => environment.open.mutate()}
            opening={environment.open.isPending}
          />

          <Dialog open={removeOpen} onOpenChange={setRemoveOpen}>
            <DialogContent showCloseButton={false}>
              <DialogTitle>Remove {environment.space.name}?</DialogTitle>
              <DialogDescription>
                Saved sign-ins for this browser will be removed. Existing reports stay.
              </DialogDescription>
              {environment.remove.error ? (
                <FieldError>
                  {environment.remove.error instanceof Error
                    ? environment.remove.error.message
                    : "Relay could not remove this browser."}
                </FieldError>
              ) : null}
              <div className="flex flex-wrap items-center justify-end gap-2.5">
                <DialogClose render={<Button variant="ghost">Cancel</Button>} />
                <Button
                  variant="destructive"
                  onClick={() => environment.remove.mutate()}
                  disabled={environment.remove.isPending}
                >
                  {environment.remove.isPending ? "Removing…" : "Remove browser"}
                </Button>
              </div>
            </DialogContent>
          </Dialog>
        </>
      ) : null}
    </LibraryPage>
  );
}
