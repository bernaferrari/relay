import { useMemo, useState } from "react";
import { CalendarClock, Download, Monitor, ShieldCheck } from "lucide-react";
import { Button } from "@relay/ui-react/components/button";
import { Checkbox } from "@relay/ui-react/components/checkbox";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@relay/ui-react/components/dialog";
import { Progress } from "@relay/ui-react/components/progress";
import { Input } from "@relay/ui-react/components/input";
import { currentE2ERunnerVersion, type E2EProject } from "@relay/protocol";
import {
  checkedWorkload,
  defaults,
  desktopCaseHash,
  desktopSelectionDigest,
  preview,
  type Suite,
} from "@relay/protocol/desktop-suite";
import { SelectField } from "../components/filter-select";

function duration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  const remaining = seconds % 60;
  return (
    [hours && hours + "h", minutes && minutes + "m", remaining && remaining + "s"]
      .filter(Boolean)
      .join(" ") || "0s"
  );
}
const macs = (n: number) => n + " " + (n === 1 ? "Mac" : "Macs");

function savedSelection(project: E2EProject, target: string) {
  const pairs = project.tests.filter((t) => t.target === target);
  const cases = pairs.filter((t) => t.kind !== "setup" && t.disposition === "run");
  const count = cases.length;
  const skipped = pairs.filter((t) => t.disposition === "skip").length;
  const malformed = pairs.some(
    (t) => t.kind !== undefined && t.kind !== "test" && t.kind !== "setup",
  );
  const ids = cases.map((t) => t.id);
  const problem = skipped
    ? "Resolve " +
      skipped +
      " skipped " +
      (skipped === 1 ? "entry" : "entries") +
      " and refresh the project before exporting."
    : count > 10000
      ? "Choose a target with at most 10,000 tests."
      : !count
        ? "This target needs at least one runnable test."
        : project.version !== currentE2ERunnerVersion ||
            malformed ||
            new Set(ids).size !== count ||
            ids.some((id) => !id)
          ? "Refresh the project with e2e " + currentE2ERunnerVersion + " before planning."
          : !/^e2e\.config\.[mc]?[jt]s$/.test(project.configFile)
            ? "Use the default e2e configuration for a scheduled project."
            : undefined;
  const digest = problem ? undefined : desktopSelectionDigest(target, ids.map(desktopCaseHash));
  return { count, problem, digest, serial: cases.some((t) => t.serialId) };
}

function download(suite: Suite) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(suite, null, 2) + "\n"], { type: "application/json" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "suite.json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
}

const controls = [
  ["machines", "Macs to model", 0, 128],
  ["estimateSeconds", "Seconds per test", 1, 86400],
  ["periodMinutes", "Window (min)", 5, 1440],
  ["batch", "Tests per shard", 1, 10000],
  ["overheadSeconds", "Setup per shard (s)", 0, 86400],
  ["reserveMinutes", "Reserve (min)", 0, 1439],
  ["offsetMinutes", "UTC offset (min)", 0, 1439],
] as const;

function estimate(suite: Suite, machines: number) {
  try {
    if (!Number.isInteger(machines) || machines < 0 || machines > 128)
      return { error: "Choose a whole number of Macs from 0 to 128." };
    checkedWorkload(suite);
    return { workload: preview(suite, suite.minimumTests, machines) };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Check the workload settings.";
    const field = controls.find(([key]) => message.endsWith("for " + key + "."));
    return { error: field ? message.replace(field[0], field[1]) : message };
  }
}

function Forecast({ plan }: { plan: ReturnType<typeof preview> }) {
  const {
    minimumMachines,
    minimumWithOneUnavailable,
    estimateSeconds,
    spareSeconds,
    withOneUnavailableSeconds,
  } = plan;
  const budget = plan.suite.periodMinutes * 60;
  return (
    <div className="grid gap-3 rounded-xl border bg-muted/30 p-4 tabular-nums" aria-live="polite">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <strong className="text-lg font-semibold tracking-tight">
          {estimateSeconds === null ? "No Macs selected" : duration(estimateSeconds) + " estimated"}
        </strong>
        {spareSeconds !== null && (
          <span
            className={plan.fits ? "text-xs font-medium" : "text-xs font-medium text-destructive"}
          >
            {duration(Math.abs(spareSeconds))} {plan.fits ? "spare" : "over budget"}
          </span>
        )}
      </div>
      {estimateSeconds !== null && (
        <Progress
          aria-label="Estimated share of the run window"
          value={Math.min(100, (100 * estimateSeconds) / budget)}
          className={
            plan.fits
              ? "[&_[data-slot=progress-track]]:h-2"
              : "[&_[data-slot=progress-track]]:h-2 [&_[data-slot=progress-indicator]]:bg-destructive"
          }
        />
      )}
      <div className="grid gap-1 text-xs text-muted-foreground">
        <p>
          {minimumMachines
            ? "Estimated minimum of " + macs(minimumMachines)
            : "No configuration with up to 128 Macs fits"}
          {minimumWithOneUnavailable
            ? ". Plan for " + macs(minimumWithOneUnavailable) + " with one offline."
            : ". No fit with one Mac offline."}
        </p>
        {withOneUnavailableSeconds != null && (
          <p>
            With {plan.machines - 1} of {plan.machines} Macs available, allow{" "}
            {duration(withOneUnavailableSeconds)}.
          </p>
        )}
        {plan.machines ? (
          <p>
            Shared pool estimate with {plan.shards} {plan.shards === 1 ? "shard" : "shards"} and{" "}
            {plan.suite.reserveMinutes} min of reserve.
          </p>
        ) : (
          <p>You can save this suite before connecting a Mac.</p>
        )}
      </div>
    </div>
  );
}

function TargetPlan({ project, target }: { project: E2EProject; target: string }) {
  const { count, digest, serial, problem } = useMemo(
    () => savedSelection(project, target),
    [project, target],
  );
  const [exact, setExact] = useState(true);
  const [fields, setFields] = useState(() => ({
    machines: String(!problem ? (preview(defaults, count, 0).minimumMachines ?? 1) : 1),
    estimateSeconds: String(defaults.estimateSeconds),
    periodMinutes: String(defaults.periodMinutes),
    batch: String(defaults.batch),
    overheadSeconds: String(defaults.overheadSeconds),
    reserveMinutes: String(defaults.reserveMinutes),
    offsetMinutes: String(defaults.offsetMinutes),
  }));
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const number = (key: keyof typeof fields) =>
    fields[key].trim() === "" ? NaN : Number(fields[key]);
  const suite: Suite = {
    version: 1,
    target,
    minimumTests: count,
    batch: number("batch"),
    estimateSeconds: number("estimateSeconds"),
    overheadSeconds: number("overheadSeconds"),
    periodMinutes: number("periodMinutes"),
    offsetMinutes: number("offsetMinutes"),
    reserveMinutes: number("reserveMinutes"),
    ...(exact && digest ? { selectionDigest: digest } : {}),
  };
  const result = problem ? { error: problem } : estimate(suite, number("machines"));
  const range = (control: (typeof controls)[number]) => {
    const [key, label, min, max] = control;
    const value = number(key);
    const invalid = !Number.isInteger(value) || value < min || value > max;
    return (
      <label key={key} className="grid min-w-0 content-end gap-1.5 text-xs font-medium">
        {label}
        <Input
          type="number"
          required
          step={1}
          min={min}
          max={max}
          value={fields[key]}
          aria-invalid={invalid}
          onChange={(e) => {
            setError("");
            setFields({ ...fields, [key]: e.currentTarget.value });
          }}
        />
      </label>
    );
  };
  const plan = result.workload;
  return (
    <>
      <div className="grid gap-4">
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {controls.slice(0, 3).map(range)}
        </div>
        {plan && <Forecast plan={plan} />}
        <details className="group">
          <summary className="cursor-pointer text-sm font-medium">
            Timing and batch settings
          </summary>
          <div className="mt-3 grid grid-cols-2 gap-3">{controls.slice(3).map(range)}</div>
          <p className="mt-2 text-xs text-muted-foreground">
            The offset sets the first start after midnight UTC. Each window must divide a full day
            evenly.
          </p>
        </details>
        {result.error && (
          <p role="alert" className="text-sm text-destructive">
            {result.error}
          </p>
        )}
        {serial && (
          <p className="text-xs text-muted-foreground">
            Serial groups stay together and can take longer than this estimate.
          </p>
        )}
        {!problem && (
          <div className="flex items-start gap-3 border-t pt-4">
            <Checkbox
              id="suite-exact"
              checked={exact}
              onCheckedChange={setExact}
              aria-describedby="suite-exact-note"
            />
            <div className="grid gap-1">
              <label className="text-sm font-medium leading-4" htmlFor="suite-exact">
                Require {count === 1 ? "this exact test" : "these exact " + count + " tests"}
              </label>
              <p id="suite-exact-note" className="text-xs text-muted-foreground">
                {exact
                  ? "If a test is added, removed or replaced, planning stops before dispatch."
                  : "Only the minimum count of " +
                    count +
                    " is checked. A replacement test could go unnoticed."}
              </p>
            </div>
          </div>
        )}
        {plan && (
          <div className="flex items-start gap-2 text-xs text-muted-foreground">
            <CalendarClock aria-hidden="true" className="size-4 shrink-0" />
            <span>
              {plan.startsUtc.length} {plan.startsUtc.length === 1 ? "window" : "windows"} daily
              from {plan.startsUtc[0]} UTC. Saving leaves your schedule unchanged.
            </span>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-4">
        {plan && saved === JSON.stringify(suite) ? (
          <span role="status" className="mr-auto text-xs text-muted-foreground">
            Download started
          </span>
        ) : null}
        <DialogClose render={<Button variant="outline" />}>Cancel</DialogClose>
        <Button
          disabled={!plan}
          onClick={() => {
            if (!plan) return;
            try {
              download(plan.suite);
              setError("");
              setSaved(JSON.stringify(plan.suite));
            } catch {
              setError("Could not start the download. Check your browser’s download settings.");
            }
          }}
        >
          <Download aria-hidden="true" />
          Download suite.json
        </Button>
      </div>
    </>
  );
}

export function DesktopSuitePlanner({ project }: { project: E2EProject }) {
  const options = useMemo(
    () =>
      [...new Set(project.tests.map((test) => test.target))].map((value) => ({
        value,
        label: value,
      })),
    [project.tests],
  );
  const preferred = options.find((o) => o.value.toLowerCase() === "macos") ?? options[0];
  const [target, setTarget] = useState("");
  if (!preferred) return null;
  const current = options.find((o) => o.value === target)?.value ?? preferred.value;
  return (
    <Dialog>
      <DialogTrigger render={<Button variant="outline" />}>
        <Monitor aria-hidden="true" />
        Plan suite
      </DialogTrigger>
      <DialogContent className="max-h-[90dvh] min-w-0 gap-4 overflow-y-auto p-5 sm:max-w-lg">
        <div className="grid min-w-0 gap-1.5 pr-5">
          <DialogTitle>Plan a desktop suite</DialogTitle>
          <DialogDescription className="text-xs">
            Estimate timings for the tests in this project.
          </DialogDescription>
        </div>
        {options.length > 1 ? (
          <SelectField label="Target" options={options} value={current} onValueChange={setTarget} />
        ) : (
          <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
            <ShieldCheck className="size-4 shrink-0" aria-hidden="true" />
            <span className="truncate">
              {project.name} · {current}
            </span>
          </div>
        )}
        <TargetPlan key={project.id + ":" + current} project={project} target={current} />
      </DialogContent>
    </Dialog>
  );
}
