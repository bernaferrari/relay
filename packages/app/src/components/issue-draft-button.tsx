/** @jsxImportSource react */
import { redactIssueText, type LinkedIssue } from "@relay/protocol";
import {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogDescription,
  DialogHeader,
  DialogFooter,
} from "@relay/ui-react/components/dialog";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import { Label } from "@relay/ui-react/components/label";
import { Textarea } from "@relay/ui-react/components/textarea";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouteContext } from "@tanstack/react-router";
import { Copy, FileWarning, RefreshCw, Send } from "lucide-react";
import { useId, useMemo, useState } from "react";
import {
  composeProductIssue,
  providerNames,
  type IntegrationsProductService,
  type ProductIssueDraft,
  type ProductIssueSource,
} from "../data/integration-product-service";
import { SelectField } from "./filter-select";

export function IssueDraftButton({ source }: { source: ProductIssueSource }) {
  const draft = useMemo(() => composeProductIssue(source), [source]);
  return (
    <Dialog key={draft.id}>
      <DialogTrigger render={<Button variant="outline" />}>
        <FileWarning aria-hidden="true" /> Draft issue
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
        <IssueDraftForm draft={draft} />
      </DialogContent>
    </Dialog>
  );
}

function IssueDraftForm({ draft }: { draft: ProductIssueDraft }) {
  const { settingsService } = useRouteContext({ from: "__root__" });
  const service = settingsService.integrations;
  const id = useId();
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState(false);
  const [title, setTitle] = useState(draft.title);
  const [body, setBody] = useState(draft.body);
  const [selected, setSelected] = useState("");
  const providers = useQuery({
    queryKey: ["settings", "integrations"],
    queryFn: () => service!.list(),
    enabled: Boolean(service),
    retry: false,
  });
  const options = (providers.data ?? []).flatMap(({ name, target }) =>
    target
      ? [{ value: JSON.stringify(target), label: name + " · " + target.destination, target, name }]
      : [],
  );
  const links = useQuery({
    queryKey: ["issue-links", draft.source, options.map(({ target }) => target)],
    queryFn: () => service!.links(draft.source),
    enabled: Boolean(service) && options.some(({ target }) => target.provider !== "slack"),
    retry: false,
    gcTime: 0,
  });
  const choice = options.find((option) => option.value === selected);
  const safeTitle = redactIssueText(title.trim()).value;
  const safeBody = redactIssueText(body.trim()).value;
  const titleTooLong = safeTitle.length > (choice?.target.provider === "jira" ? 255 : 256);
  const delivery = useMutation({
    onSuccess: () => {
      if (choice?.target.provider !== "slack") void links.refetch();
    },
    retry: false,
    mutationFn: async () => {
      if (!service || !choice) throw new Error("Choose a destination.");
      return service.deliver({
        target: choice.target,
        source: draft.source,
        title: safeTitle,
        body: safeBody,
        confirmation: "send-reviewed-draft",
      });
    },
  });
  const locked = delivery.isPending || delivery.isSuccess;
  function edited() {
    setCopied(false);
    setCopyError(false);
    delivery.reset();
  }
  async function copyDraft() {
    try {
      await navigator.clipboard.writeText(safeTitle + "\n\n" + safeBody);
      setCopyError(false);
      setCopied(true);
    } catch {
      setCopyError(true);
    }
  }
  return (
    <>
      <DialogHeader>
        <DialogTitle>Review issue draft</DialogTitle>
        <DialogDescription>
          Check for private details before sharing. Only the title and body leave Relay. Screenshots
          and logs stay in the workspace.
        </DialogDescription>
      </DialogHeader>
      {service && links.data?.length ? (
        <section aria-label="Linked issues" className="grid gap-1">
          <h3 className="text-sm font-medium">Linked issues</h3>
          <ul className="max-h-40 divide-y overflow-y-auto">
            {links.data.map((issue) => (
              <LinkedIssueRow
                key={JSON.stringify([issue.target, issue.reference])}
                issue={issue}
                source={draft.source}
                service={service}
              />
            ))}
          </ul>
        </section>
      ) : null}
      {links.isError ? (
        <p role="alert">
          Could not load linked issues. Check the destination before creating another issue.
        </p>
      ) : null}
      <div className="grid gap-1.5">
        <Label htmlFor={id + "-title"}>Title</Label>
        <Input
          id={id + "-title"}
          maxLength={256}
          value={title}
          readOnly={locked}
          onChange={(event) => {
            edited();
            setTitle(event.currentTarget.value);
          }}
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor={id + "-body"}>Body</Label>
        <Textarea
          id={id + "-body"}
          className="field-sizing-fixed max-h-72 resize-y font-mono text-xs leading-5"
          maxLength={8192}
          rows={10}
          value={body}
          readOnly={locked}
          onChange={(event) => {
            edited();
            setBody(event.currentTarget.value);
          }}
        />
        {draft.redaction.applied || title.trim() !== safeTitle || body.trim() !== safeBody ? (
          <p className="text-xs text-muted-foreground">
            Detected sensitive values are redacted when copied or sent.
          </p>
        ) : null}
      </div>
      {providers.isError ? (
        <p role="alert">Could not load destinations. You can still copy the draft.</p>
      ) : options.length ? (
        <SelectField
          label="Send to"
          value={selected}
          placeholder="Choose a destination"
          options={options}
          disabled={locked}
          onValueChange={(next) => {
            edited();
            setSelected(next);
          }}
        />
      ) : (
        <p className="text-xs text-muted-foreground">
          {providers.isFetching
            ? "Checking destinations…"
            : "You can set up GitHub, Linear, Jira or Slack in Settings → Integrations."}
        </p>
      )}
      {titleTooLong ? (
        <p role="alert">
          Shorten the title to {choice?.target.provider === "jira" ? 255 : 256} characters before
          sending.
        </p>
      ) : null}
      {copyError ? (
        <p role="alert">Clipboard unavailable. Select the draft text to copy it manually.</p>
      ) : null}
      {delivery.isError ? <p role="alert">{delivery.error.message}</p> : null}
      {delivery.data ? (
        <p role="status" className="text-sm text-success-foreground">
          {delivery.data.duplicate ? "Previously sent" : "Sent"} to {choice?.name} ·{" "}
          {delivery.data.reference}
        </p>
      ) : null}
      <DialogFooter>
        <DialogClose render={<Button variant="ghost">Close</Button>} />
        <Button variant={choice ? "outline" : "default"} onClick={() => void copyDraft()}>
          <Copy aria-hidden="true" /> {copied ? "Copied" : "Copy draft"}
        </Button>
        {choice && !delivery.isSuccess && !providers.isError ? (
          <Button
            disabled={
              delivery.isPending || providers.isFetching || !safeTitle || !safeBody || titleTooLong
            }
            onClick={() => delivery.mutate()}
          >
            <Send aria-hidden="true" />
            {delivery.isPending
              ? "Sending…"
              : choice.target.provider === "slack"
                ? "Send to Slack"
                : "Create issue in " + choice.name}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}

function LinkedIssueRow({
  issue,
  source,
  service,
}: {
  issue: LinkedIssue;
  source: ProductIssueDraft["source"];
  service: IntegrationsProductService;
}) {
  const { target, reference } = issue;
  const [lastStatus, setLastStatus] = useState(issue.status);
  const refresh = useMutation({
    retry: false,
    onSuccess: setLastStatus,
    mutationFn: () => service.refreshStatus({ source, target, reference }),
  });
  const status =
    lastStatus && lastStatus.checkedAt > (issue.status?.checkedAt ?? 0) ? lastStatus : issue.status;
  const label = providerNames[target.provider] + " " + reference;
  return (
    <li className="flex items-center justify-between gap-2 py-2 text-sm">
      <div className="min-w-0 break-words">
        <span className="font-medium">{label}</span>
        <span className="ml-2 text-xs text-muted-foreground">{target.destination}</span>
        <div aria-live="polite" className="text-xs">
          {status ? (
            <>
              {status.name} ·{" "}
              <time
                className="text-muted-foreground"
                dateTime={new Date(status.checkedAt).toISOString()}
              >
                Checked {new Date(status.checkedAt).toLocaleString()}
              </time>
            </>
          ) : (
            "Status not checked"
          )}
        </div>
        {refresh.isError ? (
          <p role="alert" className="text-xs text-destructive">
            Could not refresh {label}. Try again.
          </p>
        ) : null}
      </div>
      <Button
        variant="outline"
        size="sm"
        aria-label={"Refresh status for " + label}
        disabled={refresh.isPending}
        onClick={() => refresh.mutate()}
      >
        <RefreshCw aria-hidden="true" />
        {refresh.isPending ? "Checking…" : "Refresh status"}
      </Button>
    </li>
  );
}
