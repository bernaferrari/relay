import { BrowserSignInImport } from "./browser-sign-in-import";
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
import { Field, FieldError, FieldLabel } from "@relay/ui-react/components/field";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@relay/ui-react/components/collapsible";
import { ChevronRight, MoreHorizontal, Plus, RefreshCw } from "lucide-react";
import { useState } from "react";
import { PageLoading } from "./recording-shared";
import type { ProductBrowserAuthFixture } from "../data/browser-spaces-product-service";
import { PersonAvatar } from "./browsers-side-by-side";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import type { ProductBrowserSpace } from "../data/browser-spaces-product-service";
import type { FormEvent } from "react";
import { browserSignIns } from "./browser-environment-model";

function signInStatus(fixture: { revokedAt?: number; expiresAt?: number }): string | undefined {
  if (fixture.revokedAt !== undefined) return "Revoked";
  if (fixture.expiresAt && fixture.expiresAt <= Date.now()) return "Expired";
  return undefined;
}

export function BrowserSignIns({
  profileId,
  spaces,
  onOpenBrowser,
  opening,
}: {
  profileId: string;
  spaces: readonly ProductBrowserSpace[];
  onOpenBrowser(): void;
  opening: boolean;
}) {
  const { browserSpacesService, queryClient } = useRouteContext({ from: "__root__" });
  const [accountOpen, setAccountOpen] = useState(false);
  const [revokeFixture, setRevokeFixture] = useState<{ reference: string; name: string }>();
  const [accountName, setAccountName] = useState("");
  const accountsKey = ["browser-spaces", profileId, "accounts"];
  const fixtures = useQuery({
    queryKey: accountsKey,
    queryFn: () => browserSpacesService.listAuthenticationFixtures(profileId),
    staleTime: 5_000,
  });
  const saveAccount = useMutation({
    mutationFn: () =>
      browserSpacesService.saveAuthenticationFixture({ spaceId: profileId, name: accountName }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountsKey });
      setAccountOpen(false);
      setAccountName("");
    },
  });
  const refreshAccount = useMutation({
    mutationFn: (input: { fixtureId: string; name: string }) =>
      browserSpacesService.refreshAuthenticationFixture({ spaceId: profileId, ...input }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: accountsKey }),
  });
  const revokeAccount = useMutation({
    mutationFn: (reference: string) =>
      browserSpacesService.revokeAuthenticationFixture({ spaceId: profileId, reference }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: accountsKey });
      setRevokeFixture(undefined);
    },
  });
  function submitAccount(event: FormEvent) {
    event.preventDefault();
    saveAccount.mutate();
  }

  const { current, previous } = browserSignIns(fixtures.data ?? []);
  const issue = fixtures.error ?? saveAccount.error ?? refreshAccount.error ?? revokeAccount.error;
  function requestSave() {
    setAccountName("");
    saveAccount.reset();
    setAccountOpen(true);
  }
  function accountRow(fixture: ProductBrowserAuthFixture) {
    const status = signInStatus(fixture);
    const active = fixture.revokedAt === undefined;
    return (
      <li className="flex items-center gap-3 px-4 py-3" key={fixture.reference}>
        <PersonAvatar name={fixture.name} />
        <span className="grid min-w-0 flex-1">
          <strong className="truncate text-sm font-medium">{fixture.name}</strong>
          <small
            className={`text-xs ${status ? "text-warning-foreground" : "text-muted-foreground"}`}
          >
            {status ??
              `Saved ${new Date(fixture.createdAt).toLocaleDateString(undefined, { month: "short", day: "numeric" })}`}
          </small>
        </span>
        {active ? (
          <span className="flex shrink-0 items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => refreshAccount.mutate({ fixtureId: fixture.id, name: fixture.name })}
              disabled={refreshAccount.isPending}
              title="Replace it with the sign-in open in this browser right now"
            >
              <RefreshCw aria-hidden="true" /> Update
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button size="icon-sm" variant="ghost" aria-label={`More for ${fixture.name}`} />
                }
              >
                <MoreHorizontal aria-hidden="true" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" sideOffset={6}>
                <DropdownMenuItem
                  variant="destructive"
                  onClick={() => {
                    revokeAccount.reset();
                    setRevokeFixture(fixture);
                  }}
                  disabled={revokeAccount.isPending}
                >
                  Revoke sign-in
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        ) : null}
      </li>
    );
  }

  return (
    <>
      <section className="mt-8 grid gap-3" aria-labelledby="environment-account-title">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="grid gap-0.5">
            <h2 id="environment-account-title" className="text-base font-semibold">
              Sign-in
            </h2>
            <p className="text-sm text-muted-foreground">
              This browser opens signed in as this account, and tests start from it.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <BrowserSignInImport
              service={browserSpacesService}
              spaces={spaces}
              spaceId={profileId}
            />
            {current ? null : (
              <Button variant="outline" size="sm" onClick={requestSave}>
                <Plus aria-hidden="true" /> Save sign-in
              </Button>
            )}
          </div>
        </div>
        {fixtures.isPending ? <PageLoading label="Loading accounts…" /> : null}
        {current ? (
          <ul
            data-slot="environment-accounts"
            className="grid list-none divide-y divide-border overflow-hidden rounded-xl border border-border bg-card p-0"
          >
            {accountRow(current)}
          </ul>
        ) : !fixtures.isPending ? (
          // First time: three plain steps, with the two buttons that do them.
          <div className="grid gap-4 rounded-xl border border-dashed border-border p-5">
            <ol className="grid list-none gap-3 p-0 sm:grid-cols-3">
              {[
                ["Open the browser", "Relay opens it with its own clean profile."],
                ["Sign in to an account", "Use the site normally, like Admin or Member."],
                ["Save it here", "Name it, like Admin. Tests start signed in."],
              ].map(([title, detail], index) => (
                <li key={title} className="flex gap-3">
                  <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium tabular-nums">
                    {index + 1}
                  </span>
                  <span className="grid gap-0.5">
                    <span className="text-sm font-medium">{title}</span>
                    <span className="text-xs leading-relaxed text-muted-foreground">{detail}</span>
                  </span>
                </li>
              ))}
            </ol>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={onOpenBrowser} disabled={opening}>
                {opening ? "Opening…" : "Open browser"}
              </Button>
              <Button size="sm" variant="outline" onClick={requestSave}>
                Save sign-in
              </Button>
            </div>
          </div>
        ) : null}
        {previous.length ? (
          <Collapsible key={profileId} className="mt-3">
            <hr className="m-0 border-border" />
            <CollapsibleTrigger
              aria-label={`Earlier sign-ins, ${previous.length}`}
              className="group flex min-h-11 w-full items-center gap-2 rounded-md px-1 py-2 text-left text-sm text-muted-foreground outline-none hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2"
            >
              <ChevronRight
                className="size-4 shrink-0 group-aria-expanded:rotate-90"
                aria-hidden="true"
              />
              <span>Earlier sign-ins</span>
              <span className="text-xs tabular-nums">{previous.length}</span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <ul data-slot="environment-inactive-accounts" className="grid list-none p-0">
                {previous.map(accountRow)}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
        {issue ? (
          <FieldError>
            {issue instanceof Error ? issue.message : "Relay could not update this sign-in."}
          </FieldError>
        ) : null}
      </section>
      <Dialog open={accountOpen} onOpenChange={setAccountOpen}>
        <DialogContent showCloseButton={false}>
          <DialogTitle>Save sign-in</DialogTitle>
          <DialogDescription>
            Sign in inside this browser first, then name the account, like Admin.
          </DialogDescription>
          <form onSubmit={submitAccount}>
            <Field>
              <FieldLabel htmlFor="account-fixture-name">Account name</FieldLabel>
              <Input
                id="account-fixture-name"
                value={accountName}
                onChange={(event) => setAccountName(event.currentTarget.value)}
                placeholder="For example, Staging member"
                autoComplete="off"
                autoFocus
              />
            </Field>
            {saveAccount.error ? (
              <FieldError>
                {saveAccount.error instanceof Error
                  ? saveAccount.error.message
                  : "Relay could not save this sign-in."}
              </FieldError>
            ) : null}
            <div className="flex flex-wrap items-center justify-end gap-2.5">
              <DialogClose render={<Button variant="ghost">Cancel</Button>} />
              <Button
                type="submit"
                variant="default"
                disabled={!accountName.trim() || saveAccount.isPending}
              >
                {saveAccount.isPending ? "Saving…" : "Save"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      <Dialog
        open={Boolean(revokeFixture)}
        onOpenChange={(open) => {
          if (!open) setRevokeFixture(undefined);
        }}
      >
        <DialogContent showCloseButton={false}>
          <DialogTitle>Revoke {revokeFixture?.name}?</DialogTitle>
          <DialogDescription>
            Relay will keep the audit record and existing run evidence. This named sign-in will no
            longer be valid for future authenticated tests.
          </DialogDescription>
          {revokeAccount.error ? (
            <FieldError>
              {revokeAccount.error instanceof Error
                ? revokeAccount.error.message
                : "Relay could not revoke this sign-in."}
            </FieldError>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2.5">
            <DialogClose render={<Button variant="ghost">Cancel</Button>} />
            <Button
              variant="destructive"
              onClick={() => {
                if (revokeFixture) revokeAccount.mutate(revokeFixture.reference);
              }}
              disabled={!revokeFixture || revokeAccount.isPending}
            >
              {revokeAccount.isPending ? "Revoking…" : "Revoke sign-in"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
