import { useState, type CSSProperties } from "react";
import { Input } from "@relay/ui-react/components/input";
import { Button } from "@relay/ui-react/components/button";
import {
  Calculator,
  Clock3,
  Download,
  Terminal,
  Check,
  Copy,
  Server,
  ChevronRight,
} from "lucide-react";
import { checkedWorkload, defaults, preview } from "@relay/protocol/desktop-suite";
import { duration, downloadSuite } from "./desktop-suite-format";
import { fleetCapacity, type FleetWorker } from "@relay/protocol/fleet";
import { plural } from "./fleet-summary";

const fields = [
  ["minimumTests", "Tests", 1, 10000],
  ["machines", "Macs", 0, 128],
  ["estimateSeconds", "Seconds per test", 1, 86400],
  ["periodMinutes", "Window in minutes", 5, 1440],
] as const;

const tuning = [
  ["batch", "Tests per batch", 1, 10000],
  ["overheadSeconds", "Setup seconds per batch", 0, 86400],
  ["reserveMinutes", "Reserve in minutes", 0, 1439],
  ["offsetMinutes", "UTC offset in minutes", 0, 1439],
] as const;
type WorkloadValues = Record<(typeof fields | typeof tuning)[number][0] | "target", string>;

function estimate(fieldsValue: WorkloadValues) {
  const target = fieldsValue.target.trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(target))
    return { error: "Enter one E2E target name, such as macOS." };
  for (const [key, label, min, max] of [...fields, ...tuning]) {
    const value = Number(fieldsValue[key]);
    if (
      fieldsValue[key].trim() === "" ||
      !Number.isSafeInteger(value) ||
      value < min ||
      value > max
    )
      return { error: label + " must be a whole number from " + min + " to " + max + "." };
  }
  const periodMinutes = Number(fieldsValue.periodMinutes);
  if (1440 % periodMinutes)
    return {
      error: "Choose a window that divides a full day evenly, such as 60, 120 or 180 minutes.",
    };
  if (
    Number(fieldsValue.offsetMinutes) >= periodMinutes ||
    Number(fieldsValue.reserveMinutes) >= periodMinutes
  )
    return { error: "Reserve and UTC offset must each be shorter than the run window." };
  const suite = checkedWorkload({
    ...defaults,
    target,
    batch: Number(fieldsValue.batch),
    overheadSeconds: Number(fieldsValue.overheadSeconds),
    offsetMinutes: Number(fieldsValue.offsetMinutes),
    minimumTests: Number(fieldsValue.minimumTests),
    periodMinutes,
    estimateSeconds: Number(fieldsValue.estimateSeconds),
    reserveMinutes: Number(fieldsValue.reserveMinutes),
  });
  return { plan: preview(suite, suite.minimumTests, Number(fieldsValue.machines)) };
}

function Load({
  label,
  seconds,
  windowMinutes,
}: {
  label: string;
  seconds: number | null | undefined;
  windowMinutes: number;
}) {
  const budget = windowMinutes * 60;
  const fits = seconds != null && seconds <= budget;
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
        <span className="font-medium">{label}</span>
        <span className="font-semibold tabular-nums">
          {seconds == null ? "No capacity" : duration(seconds)}
        </span>
      </div>
      <div className="h-2 overflow-hidden rounded-sm bg-muted-foreground/15" aria-hidden="true">
        <div
          className={"h-full w-(--load) rounded-sm " + (fits ? "bg-primary" : "bg-warning")}
          style={
            { "--load": Math.min(100, ((seconds ?? 0) * 100) / budget) + "%" } as CSSProperties
          }
        />
      </div>
      <span className="text-xs text-muted-foreground">
        {seconds == null
          ? "At least one active Mac is required."
          : duration(Math.abs(budget - seconds)) + (fits ? " to spare" : " over the window")}
      </span>
    </div>
  );
}

function QuickStart() {
  const command = "pnpm e2e:host:rehearse --tests 20 --machines 2 --fault --monitor";
  const [copied, setCopied] = useState<"copied" | "failed">();
  return (
    <section className="grid gap-3 rounded-xl border bg-card p-5">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <Terminal className="size-4 text-muted-foreground" aria-hidden="true" />
        Try Fleet on this Mac
      </h2>
      <p className="max-w-2xl text-sm leading-5 text-muted-foreground">
        Run this from the Relay checkout to start two local workers. One offline test fails on
        purpose so you can investigate it here.
      </p>
      <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted pl-3">
        <code className="min-w-0 flex-1 py-2 text-xs wrap-anywhere select-all">{command}</code>
        <Button
          variant="ghost"
          size="icon"
          className="size-11"
          aria-label="Copy rehearsal command"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(command);
              setCopied("copied");
            } catch {
              setCopied("failed");
            }
          }}
        >
          {copied === "copied" ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        </Button>
      </div>
      {copied && (
        <p role="status" className="text-xs">
          {copied === "copied"
            ? "Command copied"
            : "Select the command and copy it with your keyboard."}
        </p>
      )}
      <p className="text-sm leading-5 text-muted-foreground">
        Keep the terminal open. Run the printed viewer or operator command in another terminal to
        open Relay Desktop.
      </p>
      <details className="group border-t pt-1">
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-sm text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
          <Server className="size-4" aria-hidden="true" />
          Connect an existing coordinator
          <ChevronRight className="ml-auto size-4 group-open:rotate-90" aria-hidden="true" />
        </summary>
        <p className="text-sm leading-6 text-muted-foreground wrap-anywhere">
          On the local Relay server, set <code>RELAY_FLEET_VIEWER</code> to the absolute path of
          your private viewer file. For worker controls, set <code>RELAY_FLEET_OPERATOR</code>{" "}
          instead. Restart the server and refresh Fleet. Keep these files private.
        </p>
      </details>
    </section>
  );
}

function LiveCapacity({
  workers,
  plan,
  apply,
}: {
  workers: FleetWorker[];
  plan: ReturnType<typeof preview>;
  apply: (count: number) => void;
}) {
  const { suite, machines } = plan;
  const { selected, shared, eligible, ready, current, slots } = fleetCapacity(
    workers,
    suite,
    machines,
  );
  const count = selected.length;
  return (
    <div className="grid min-w-0 gap-3 border-t pt-4">
      <h3 className="text-sm font-semibold wrap-anywhere">Ready together for {suite.target}</h3>
      <p className="text-sm leading-5 text-muted-foreground">
        {eligible === 0 ? (
          "No worker advertises this target."
        ) : (
          <>
            <strong className="font-medium text-foreground">
              {count} of {eligible} workers
            </strong>{" "}
            can start together with separate resources.{" "}
            {eligible - ready > 0 && <>{eligible - ready} unavailable.</>}
          </>
        )}
      </p>
      {shared.length > 0 && (
        <p className="text-sm leading-5 wrap-anywhere">
          Shared by idle workers · {shared.join(", ")}
        </p>
      )}
      {count > 0 && (
        <details className="group min-w-0">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-1 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
            <ChevronRight className="size-4 group-open:rotate-90" aria-hidden="true" />
            Compatible workers
          </summary>
          <p className="text-sm leading-5 text-muted-foreground wrap-anywhere">
            {selected.join(", ")}
          </p>
        </details>
      )}
      {machines > 0 && slots < machines && (
        <Load
          label={"With " + slots + " available now"}
          seconds={current?.needed}
          windowMinutes={suite.periodMinutes}
        />
      )}
      {count > 0 && count !== machines && count <= 128 && (
        <Button
          variant="outline"
          className="min-h-11 justify-self-start"
          onClick={() => apply(count)}
        >
          Model {plural(count, "available Mac")}
        </Button>
      )}
      <p className="text-xs leading-5 text-muted-foreground">
        One possible group based on current reservations. The coordinator checks the project and
        build before assignment.
      </p>
    </div>
  );
}

export function FleetCapacity({
  unconfigured,
  workers,
  connected,
}: {
  unconfigured: boolean;
  workers?: FleetWorker[];
  connected?: boolean;
}) {
  const targets = [...new Set(workers?.flatMap((w) => w.targets))].sort();
  const [values, setValues] = useState<WorkloadValues>(() => {
    const target = targets.includes(defaults.target)
      ? defaults.target
      : (targets[0] ?? defaults.target);
    return {
      target,
      minimumTests: "800",
      machines: String(
        Math.min(128, workers?.filter((w) => w.targets.includes(target)).length ?? 5),
      ),
      estimateSeconds: String(defaults.estimateSeconds),
      periodMinutes: String(defaults.periodMinutes),
      batch: String(defaults.batch),
      overheadSeconds: String(defaults.overheadSeconds),
      reserveMinutes: String(defaults.reserveMinutes),
      offsetMinutes: String(defaults.offsetMinutes),
    };
  });
  const [saved, setSaved] = useState("");
  const change = (key: keyof WorkloadValues, value: string) => {
    setValues((prev) => ({ ...prev, [key]: value }));
    setSaved("");
  };
  const numberFields = (items: typeof fields | typeof tuning) =>
    items.map(([key, label, min, max]) => (
      <label key={key} className="grid min-w-0 content-start gap-1.5 text-sm font-medium">
        {label}
        <Input
          type="number"
          value={values[key]}
          min={min}
          max={max}
          step={1}
          className="h-11 text-base tabular-nums md:text-sm"
          onChange={(e) => change(key, e.currentTarget.value)}
        />
      </label>
    ));
  const { plan, error } = estimate(values);
  return (
    <div className="grid min-w-0 gap-5">
      <section className="grid min-w-0 overflow-hidden rounded-xl border bg-card @2xl:grid-cols-[1.08fr_1fr]">
        <div className="grid min-w-0 content-start gap-5 p-5 sm:p-6">
          <div className="grid gap-1.5">
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <Calculator className="size-4 text-muted-foreground" aria-hidden="true" />
              Capacity planner
            </h2>
            <p className="text-sm leading-5 text-muted-foreground">
              Estimate how many Macs you’ll need for each run.
            </p>
          </div>
          <div className="grid min-w-0 grid-cols-2 gap-4">{numberFields(fields)}</div>
          <details className="group min-w-0 border-y">
            <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
              <ChevronRight aria-hidden="true" className="size-4 group-open:rotate-90" />
              Target and timing
            </summary>
            <label className="mb-4 grid gap-1.5 text-sm font-medium">
              E2E target
              <Input
                list="fleet-targets"
                maxLength={128}
                value={values.target}
                className="h-11 text-base md:text-sm"
                onChange={(e) => change("target", e.currentTarget.value)}
              />
              <datalist id="fleet-targets">
                {targets.map((target) => (
                  <option key={target} value={target} />
                ))}
              </datalist>
            </label>
            <div className="mb-4 grid grid-cols-2 gap-4">{numberFields(tuning)}</div>
          </details>
          <div className="grid justify-items-start gap-2">
            <Button
              disabled={!plan}
              className="min-h-11"
              onClick={() => {
                if (!plan) return;
                try {
                  downloadSuite(plan.suite);
                  setSaved("Download started.");
                } catch {
                  setSaved("Check your download settings and try again.");
                }
              }}
            >
              <Download aria-hidden="true" />
              Download suite.json
            </Button>
            <p className="text-xs leading-5 text-muted-foreground" role="status">
              {saved ||
                (plan && (
                  <>
                    Uses <span className="font-medium wrap-anywhere">{plan.suite.target}</span> and
                    the test count as a minimum. Saving leaves your schedule unchanged.
                  </>
                ))}
            </p>
          </div>
        </div>
        <div
          className="grid min-w-0 content-start gap-5 border-t bg-muted/30 p-5 sm:p-6 @2xl:border-t-0 @2xl:border-l"
          aria-live="polite"
        >
          {plan ? (
            <>
              <div className="grid gap-1">
                <h3 className="flex items-center gap-2 text-base font-semibold">
                  <Clock3 className="size-4 text-muted-foreground" aria-hidden="true" />
                  {plan.minimumMachines
                    ? plural(plan.minimumMachines, "Mac") + " minimum"
                    : "More than 128 Macs needed"}
                </h3>
                <p className="text-sm leading-5 text-muted-foreground">
                  {plan.minimumWithOneUnavailable
                    ? "Use " +
                      plural(plan.minimumWithOneUnavailable, "Mac") +
                      " to cover one offline worker."
                    : "The schedule won’t fit with one worker offline."}
                </p>
              </div>
              <Load
                label={"With " + plural(plan.machines, "Mac")}
                seconds={plan.estimateSeconds}
                windowMinutes={plan.suite.periodMinutes}
              />
              {plan.machines > 0 && (
                <Load
                  label="One Mac offline"
                  seconds={plan.withOneUnavailableSeconds}
                  windowMinutes={plan.suite.periodMinutes}
                />
              )}
              <p className="text-xs leading-5 text-muted-foreground">
                Assumes independent tests, {plan.shards} {plan.shards === 1 ? "batch" : "batches"},{" "}
                {plan.suite.overheadSeconds}s of setup per batch and {plan.suite.reserveMinutes} min
                of reserve. First run at {plan.startsUtc[0]} UTC each day.
              </p>
              {workers && connected && (
                <LiveCapacity
                  workers={workers}
                  plan={plan}
                  apply={(n) => change("machines", String(n))}
                />
              )}
            </>
          ) : (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </div>
      </section>
      {unconfigured && <QuickStart />}
    </div>
  );
}
