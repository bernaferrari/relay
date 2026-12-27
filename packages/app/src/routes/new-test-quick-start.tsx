/** @jsxImportSource react */
import { useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import { Label } from "@relay/ui-react/components/label";
import { RadioGroup, RadioGroupItem } from "@relay/ui-react/components/radio-group";
import { Textarea } from "@relay/ui-react/components/textarea";
import { ArrowRight, Globe, LoaderCircle, Smartphone } from "lucide-react";
import type { ProductBrowserSpace } from "../data/browser-spaces-product-service";
import { websiteGoal } from "../data/website-goal";
import { SelectField } from "../components/filter-select";
import { parseWebsiteAddress, websiteAddress, websiteHost } from "./new-test-website";
export { websiteAddress, websiteHost } from "./new-test-website";

/** Websites people tested before, newest first, one per host. */
export function recentWebsites(spaces: readonly ProductBrowserSpace[], limit = 6): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const space of [...spaces].sort((left, right) => right.updatedAt - left.updatedAt)) {
    if (!websiteAddress(space.startUrl)) continue;
    const host = websiteHost(space.startUrl);
    if (!host || seen.has(host) || /^(127\.0\.0\.1|localhost)(:|$)/.test(host)) continue;
    seen.add(host);
    result.push(space.startUrl);
    if (result.length >= limit) break;
  }
  return result;
}

/** A saved login people can record and run as. */
export type WebsiteAccount = { reference: string; name: string; targetId: string };

const authoringMethods = [
  {
    value: "record",
    title: "Record actions",
    detail: "Record clicks and typing.\nNo model key needed.",
  },
  {
    value: "describe",
    title: "Describe steps",
    detail: "Write exact steps or ask AI.\nAI runs need a model key.",
  },
] as const;

const trainBookingSteps = 'Click "Reserve seats"\nCheck "Booking confirmed" is visible';

function goalHint(analysis: ReturnType<typeof websiteGoal>): string {
  switch (analysis.kind) {
    case "empty":
      return "Write one step per line, or describe a goal for AI.";
    case "yaml":
      return "Relay will import the steps from your YAML file.";
    case "invalid":
      return analysis.issue;
    case "description":
      return `This test may use a model. Line ${analysis.line} doesn’t match a local step.`;
    case "local":
      return analysis.steps.length === 1
        ? "This step runs locally without a model. Relay saves a screenshot."
        : `All ${analysis.steps.length} steps run locally without a model. Relay saves a screenshot after each step.`;
  }
}

export function NewTestQuickStart({
  sample,
  onDescribe,
  recent,
  progress,
  error,
  onStart,
  onUseDevice,
  manualAction,
  accountsFor,
  rememberedAccount,
  initialAddress,
  address: controlledAddress,
  initialAccount,
  setupStatus = "ready",
  onRetrySetup,
  onMethodChange,
  onAddressChange,
}: {
  /** Prefilled website, e.g. from "New test as this account". */
  sample?: string;
  initialAddress?: string;
  address?: string;
  /** Preselected saved login for the prefilled website. */
  initialAccount?: string;
  setupStatus?: "loading" | "unavailable" | "ready";
  onRetrySetup?(): void;
  onMethodChange?(): void;
  onAddressChange?(value: string): void;
  recent: readonly string[];
  /** Saved logins that work on this website address. */
  accountsFor?(url: string): readonly WebsiteAccount[];
  /** The login last used for this website, if any. */
  rememberedAccount?(url: string): string | undefined;
  /** What Relay is doing right now ("Opening shop.example.com…"), while starting. */
  progress?: string;
  error?: string;
  onStart(url: string, account?: WebsiteAccount): void;
  /** Draft plain-English steps from a description instead of recording. */
  onDescribe?(goal: string, url: string, account?: WebsiteAccount): void;
  onUseDevice?(): void;
  manualAction?: ReactNode;
}) {
  const goalInput = useRef<HTMLTextAreaElement>(null);
  const [goal, setGoal] = useState("");
  const analysis = websiteGoal(goal);
  const [method, setMethod] = useState<"record" | "describe">("record");
  const describing = method === "describe" && Boolean(onDescribe);
  const [localValue, setValue] = useState(initialAddress ?? "");
  const value = controlledAddress ?? localValue;
  const offerSample = describing
    ? (!value || value === sample) && analysis.kind === "empty"
    : !value;
  function changeAddress(value: string) {
    setValue(value);
    onAddressChange?.(value);
  }
  const [addressTouched, setAddressTouched] = useState(false);
  const { address, issue } = parseWebsiteAddress(value);
  const invalidAddress = Boolean(issue && (addressTouched || value.includes("@")));
  const busy = Boolean(progress);
  const accounts = address ? (accountsFor?.(address) ?? []) : [];
  // undefined: not chosen yet (use the remembered one); "": explicitly Guest.
  const [chosen, setChosen] = useState<string>();
  const selectedReference =
    chosen ?? initialAccount ?? (address ? rememberedAccount?.(address) : undefined) ?? "";
  const account = accounts.find((item) => item.reference === selectedReference);
  const missingAccount = Boolean(selectedReference && !account);
  const canSubmit =
    Boolean(address) &&
    !busy &&
    setupStatus === "ready" &&
    !missingAccount &&
    (!describing || (analysis.kind !== "empty" && analysis.kind !== "invalid"));
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!canSubmit) return;
    if (describing && onDescribe) onDescribe(goal.trim(), address, account);
    else onStart(address, account);
  }
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-4 pb-8 sm:pt-16 lg:pt-24">
      <div className="@container mx-auto grid w-full max-w-lg gap-6">
        <form className="grid gap-4 sm:gap-5" onSubmit={submit} aria-label="Start a test">
          <div className="grid gap-4">
            <h2 className="text-2xl font-semibold tracking-tight" id="new-test-method">
              {onDescribe ? "How will you create this test?" : "Record a website"}
            </h2>
            {onDescribe ? (
              <RadioGroup
                className="gap-3 @sm:grid-cols-2"
                aria-labelledby="new-test-method"
                value={method}
                disabled={busy}
                onValueChange={(next) => {
                  if (next !== "record" && next !== "describe") return;
                  setMethod(next);
                  onMethodChange?.();
                }}
              >
                {authoringMethods.map(({ value, title, detail }) => (
                  <Label variant="choice" key={value} className="cursor-pointer items-start gap-3">
                    <RadioGroupItem
                      className="mt-0.5"
                      value={value}
                      aria-label={title}
                      aria-describedby={`method-${value}-detail`}
                    />
                    <span className="grid gap-1 leading-5">
                      {title}
                      <span
                        id={`method-${value}-detail`}
                        className="font-normal whitespace-pre-line text-muted-foreground"
                      >
                        {detail}
                      </span>
                    </span>
                  </Label>
                ))}
              </RadioGroup>
            ) : (
              <p className="text-sm leading-relaxed text-muted-foreground">
                Open your website here. Your clicks and typing become test steps.
              </p>
            )}
          </div>
          <div className="grid gap-2">
            <Label htmlFor="new-test-website">Website address</Label>
            <div className="relative">
              <Globe
                className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
                aria-hidden="true"
              />
              <Input
                id="new-test-website"
                aria-label="Website address"
                className="h-11 pl-9 text-base"
                type="text"
                inputMode="url"
                autoCapitalize="none"
                autoCorrect="off"
                spellCheck={false}
                autoComplete="url"
                autoFocus
                aria-describedby="new-test-address-hint"
                aria-invalid={invalidAddress}
                onPaste={() => setAddressTouched(true)}
                onBlur={() => setAddressTouched(true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") setAddressTouched(true);
                }}
                placeholder="example.com or localhost:3000"
                value={value}
                disabled={busy}
                onChange={(event) => changeAddress(event.currentTarget.value)}
              />
            </div>
            <p
              className="text-sm text-muted-foreground"
              id="new-test-address-hint"
              aria-live="polite"
            >
              {sample && !describing && value === sample
                ? "Reserve seats, then add a check for “Booking confirmed”."
                : invalidAddress
                  ? issue
                  : describing || missingAccount || setupStatus !== "ready"
                    ? "Enter the page where the test should start."
                    : account
                      ? "Relay opens the site here using the selected account."
                      : "Relay opens the site here in a fresh browser."}
            </p>
          </div>
          {sample && offerSample ? (
            <Button
              type="button"
              className="w-fit"
              variant="outline"
              disabled={busy}
              onClick={() => {
                changeAddress(sample);
                setChosen("");
                if (describing) {
                  setGoal(trainBookingSteps);
                  goalInput.current?.focus();
                }
              }}
            >
              {describing && value === sample
                ? "Use train booking steps"
                : "Try the train booking sample"}
            </Button>
          ) : null}
          {setupStatus === "unavailable" ? (
            <div
              role="alert"
              className="flex flex-wrap items-center gap-2 text-sm text-destructive"
            >
              Saved accounts or browsers could not be loaded. Your login choice has not been
              changed.
              {onRetrySetup ? (
                <Button type="button" variant="outline" size="sm" onClick={onRetrySetup}>
                  Retry setup lookup
                </Button>
              ) : null}
            </div>
          ) : setupStatus === "loading" ? (
            <p role="status" className="text-sm text-muted-foreground">
              Checking saved accounts and browsers…
            </p>
          ) : null}
          {setupStatus === "ready" && missingAccount ? (
            <p role="alert" className="text-sm text-destructive">
              The selected account is unavailable. Choose another account or Guest explicitly.
            </p>
          ) : null}
          {setupStatus === "ready" && (accounts.length || missingAccount) ? (
            <SelectField
              label="Account"
              id="new-test-account"
              value={selectedReference || "guest"}
              options={[
                { value: "guest", label: "Guest · not signed in" },
                ...accounts.map((item) => ({ value: item.reference, label: item.name })),
              ]}
              onValueChange={(value) => setChosen(value === "guest" ? "" : value)}
              placeholder="Choose an account"
              disabled={busy}
            />
          ) : null}
          {describing ? (
            <div className="grid gap-2">
              <Label htmlFor="new-test-goal">What should work?</Label>
              <Textarea
                id="new-test-goal"
                ref={goalInput}
                className="min-h-24 text-base md:text-base"
                rows={3}
                value={goal}
                required
                disabled={busy}
                spellCheck={false}
                autoCorrect="off"
                autoCapitalize="none"
                aria-invalid={analysis.kind === "invalid"}
                aria-describedby="new-test-goal-help"
                placeholder={trainBookingSteps}
                onChange={(event) => setGoal(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    event.currentTarget.form?.requestSubmit();
                  }
                }}
              />
              <p
                className={
                  analysis.kind === "invalid"
                    ? "text-sm text-destructive"
                    : "text-sm text-muted-foreground"
                }
                id="new-test-goal-help"
                role="status"
              >
                {goalHint(analysis)}
              </p>
              <details className="text-sm">
                <summary className="w-fit cursor-pointer rounded-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">
                  Examples without a model
                </summary>
                <div className="mt-2 grid gap-2">
                  <code className="rounded-lg bg-muted p-3 text-xs leading-5 whitespace-pre-wrap">
                    {
                      'Type "Lisbon" into "Destination"\nPress "Enter"\nSelect "First" from "Class"\nClick "Search"\nCheck "Available trains" is visible'
                    }
                  </code>
                  <p className="text-muted-foreground">
                    Use double quotes around the exact labels and text on your site. Keep passwords
                    out of saved steps.
                  </p>
                </div>
              </details>
            </div>
          ) : null}
          <Button type="submit" size="lg" className="h-11" disabled={!canSubmit}>
            {busy ? (
              <LoaderCircle
                className="animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
            ) : null}
            {busy
              ? describing
                ? "Creating test…"
                : "Starting…"
              : describing
                ? "Create test"
                : "Start recording"}
            {!busy ? <ArrowRight aria-hidden="true" /> : null}
          </Button>
          {progress ? (
            <p className="text-center text-sm break-words text-muted-foreground" role="status">
              {progress}
            </p>
          ) : null}
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
        </form>
        {recent.length ? (
          <div className="grid gap-2">
            <p className="text-xs font-medium tracking-wide text-muted-foreground uppercase">
              Recent websites
            </p>
            <div className="flex flex-wrap gap-2">
              {recent.map((url) => (
                <Button
                  key={url}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => changeAddress(url)}
                >
                  <Globe aria-hidden="true" /> {websiteHost(url)}
                </Button>
              ))}
            </div>
          </div>
        ) : null}
        {manualAction || onUseDevice ? (
          <div className="flex flex-wrap justify-center gap-2 border-t border-border pt-4 text-center">
            {manualAction}
            {onUseDevice ? (
              <Button type="button" variant="ghost" size="sm" onClick={onUseDevice} disabled={busy}>
                <Smartphone aria-hidden="true" /> Test a phone or tablet instead
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
