import { useEffect, useMemo, useRef, useState } from "react";
import {
  CircleDot,
  Copy,
  Square,
  X,
  Check,
  ArrowUp,
  ArrowDown,
  ListChecks,
  ChevronDown,
  Plus,
  TriangleAlert,
} from "lucide-react";
import { Button } from "@relay/ui-react/components/button";
import {
  desktopTestSource,
  desktopCuaBlocks,
  requiresPointer,
  supportsDesktopCua,
  macAppSchema,
  type DesktopRecorder,
  type MacTest,
} from "@relay/protocol";
import { describeStep, EditStep, reviewIssue, type Draft } from "./desktop-step-editor";

export function useDesktopRecording(recorder?: DesktopRecorder) {
  const [detectedChromium, setDetectedChromium] = useState(false);
  const [profileChoice, setProfileChoice] = useState<boolean>();
  const [steps, setSteps] = useState<Draft[]>([]);
  const issues = useMemo(() => steps.map((step, i) => reviewIssue(step, steps[i + 1])), [steps]);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"starting" | "recording" | "paused" | "stopped">("stopped");
  const active = useRef(false);
  const [physical, setPhysical] = useState(false);
  useEffect(() => {
    if (!recorder) return;
    const off = recorder.subscribe((event) => {
      if (!active.current) return;
      if (event.kind === "step") {
        setSteps((items) => (items.length < 200 ? [...items, event.step] : items));
      } else if (event.kind === "error" || event.kind === "stopped") {
        active.current = false;
        setPhase("stopped");
        if (event.kind === "error") setError(event.message);
      } else {
        if (event.kind === "recording" && event.chromium) setDetectedChromium(true);
        setPhase(event.kind);
      }
    });
    return () => {
      off();
      if (active.current) void recorder.stop().catch(() => {});
      active.current = false;
    };
  }, [recorder]);
  useEffect(() => {
    if (steps.length >= 200 && active.current)
      void recorder?.stop().catch(() => setError("Use Stop in the floating recorder to finish."));
  }, [steps.length, recorder]);
  async function start(app: string) {
    if (!recorder || active.current) return;
    active.current = true;
    setPhase("starting");
    setError("");
    setPhysical(false);
    try {
      await recorder.start(macAppSchema.parse(app));
    } catch (reason) {
      active.current = false;
      setPhase("stopped");
      setError(reason instanceof Error ? reason.message : "Could not start recording.");
    }
  }
  async function stop() {
    try {
      await recorder?.stop();
    } catch {
      setError("Use Stop in the floating recorder to finish.");
    }
  }
  return {
    steps,
    issues,
    setSteps(next: Draft[]) {
      setSteps(next);
      setPhysical(false);
    },
    clearSteps() {
      setSteps([]);
      setPhysical(false);
      setError("");
    },
    error,
    phase,
    active: phase !== "stopped",
    start,
    stop,
    isolated: profileChoice ?? detectedChromium,
    setIsolated(value: boolean) {
      setProfileChoice(value);
      setPhysical(false);
    },
    resetProfile() {
      setDetectedChromium(false);
      setProfileChoice(undefined);
    },
    physical,
    setPhysical,
  };
}

type Recording = ReturnType<typeof useDesktopRecording>;
const newCheck = { kind: "check", role: "text", label: "" } as const;
const signIn = { kind: "browser", origin: "", approveButton: "", confirmationText: "" } as const;

function ReviewSteps({ capture, disabled }: { capture: Recording; disabled: boolean }) {
  const { steps, setSteps, issues } = capture;
  const invalid = issues.flatMap((issue, i) => (issue ? [i] : []));
  const [selected, select] = useState<number | undefined>(invalid[0]);
  const [confirmClear, setConfirmClear] = useState(false);
  const list = useRef<HTMLOListElement>(null);
  const full = steps.length >= 200;
  const pointer = requiresPointer(steps);
  function reveal(index: number, edit = false) {
    select(index);
    requestAnimationFrame(() => {
      const row = list.current?.children[index];
      if (!row) return;
      const target = edit
        ? (row.querySelector<HTMLElement>('[aria-invalid="true"], [data-review-action]') ??
          row.querySelector("input"))
        : null;
      const focus = target ?? row.querySelector("button");
      focus?.focus({ preventScroll: true });
      (target ?? row).scrollIntoView?.({ block: "nearest" });
    });
  }
  function replace(next: Draft[], index: number, edit = false) {
    setConfirmClear(false);
    setSteps(next);
    if (next.length) reveal(Math.min(next.length - 1, index), edit);
    else select(undefined);
  }
  function insert(step: Draft, index = steps.length) {
    if (!full) replace([...steps.slice(0, index), step, ...steps.slice(index)], index, true);
  }
  function move(index: number, offset: number) {
    const next = [...steps];
    const dest = index + offset;
    if (!next[index] || !next[dest]) return;
    [next[dest], next[index]] = [next[index], next[dest]];
    replace(next, dest);
  }
  return (
    <fieldset disabled={disabled} className="@container/steps grid min-w-0 gap-2">
      {invalid.length ? (
        <div className="flex flex-wrap items-center justify-between gap-1 text-xs" role="status">
          <span className="flex items-center gap-1.5 text-destructive">
            <TriangleAlert aria-hidden="true" className="size-3.5" />
            {invalid.length === 1 ? "1 step needs review" : invalid.length + " steps need review"}
          </span>
          <Button
            type="button"
            variant="soft"
            size="xs"
            onClick={() => {
              const next = invalid.find((i) => i > (selected ?? -1)) ?? invalid[0];
              if (next !== undefined) reveal(next, true);
            }}
          >
            Review {invalid.length > 1 ? "next" : "step"}
          </Button>
        </div>
      ) : null}
      <ol
        aria-label="Recorded steps"
        ref={list}
        className="max-h-[min(52dvh,34rem)] min-w-0 divide-y overflow-auto border-y"
      >
        {steps.map((step, i) => {
          const { icon: Icon, name, detail } = describeStep(step);
          const open = selected === i;
          const issue = issues[i];
          const errorId = "desktop-step-error-" + i;
          const n = i + 1;
          return (
            <li key={i} className={open ? "bg-muted/40" : "hover:bg-muted/30"}>
              <div className="flex min-w-0 items-center gap-1 pr-1">
                <button
                  type="button"
                  aria-expanded={open}
                  aria-describedby={issue ? errorId : undefined}
                  aria-label={`Edit step ${n}, ${name} ${detail}`.trim()}
                  className="flex min-h-10 min-w-0 flex-1 items-center gap-2 rounded-lg px-1 text-left text-sm focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  onClick={() => (open ? select(undefined) : reveal(i))}
                >
                  <span className="w-5 shrink-0 text-center text-xs text-muted-foreground tabular-nums">
                    {n}
                  </span>
                  <Icon
                    aria-hidden="true"
                    className={
                      issue
                        ? "size-4 shrink-0 text-destructive"
                        : "size-4 shrink-0 text-muted-foreground"
                    }
                  />
                  <span className="truncate">
                    <span className="font-medium">{name}</span>{" "}
                    <span className="text-muted-foreground">{detail}</span>
                  </span>
                  <ChevronDown
                    aria-hidden="true"
                    className={`ml-auto size-3.5 shrink-0 text-muted-foreground ${open ? "rotate-180" : ""}`}
                  />
                </button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label={"Remove step " + n}
                  title="Remove step"
                  onClick={() => {
                    const dest =
                      selected === undefined || selected === i
                        ? i
                        : selected > i
                          ? selected - 1
                          : selected;
                    replace(
                      steps.filter((_, j) => j !== i),
                      dest,
                    );
                  }}
                >
                  <X />
                </Button>
              </div>
              {issue ? (
                <p
                  id={errorId}
                  className={
                    open && step.kind !== "gap"
                      ? "px-2 pb-2 text-xs leading-5 text-destructive @xs/steps:pl-8"
                      : "sr-only"
                  }
                >
                  {issue.message}
                </p>
              ) : null}
              {open ? (
                <div className="grid min-w-0 grid-cols-1 gap-3 px-2 pb-3 @xs/steps:pr-5 @xs/steps:pl-8">
                  <EditStep
                    step={step}
                    index={i}
                    issue={issue}
                    change={(next) => {
                      setConfirmClear(false);
                      setSteps(steps.map((s, j) => (j === i ? next : s)));
                    }}
                  />
                  <div className="flex flex-wrap items-center gap-1">
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Move step ${n} up`}
                      title="Move up"
                      disabled={!i}
                      onClick={() => move(i, -1)}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      type="button"
                      size="icon-sm"
                      variant="ghost"
                      aria-label={`Move step ${n} down`}
                      title="Move down"
                      disabled={n === steps.length}
                      onClick={() => move(i, 1)}
                    >
                      <ArrowDown />
                    </Button>
                    {step.kind === "gap" ? (
                      <>
                        <Button
                          type="button"
                          size="sm"
                          variant="soft"
                          data-review-action=""
                          onClick={() =>
                            replace(
                              steps.map((s, j) => (i === j ? signIn : s)),
                              i,
                              true,
                            )
                          }
                        >
                          Use browser sign-in
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="soft"
                          onClick={() =>
                            replace(
                              steps.map((s, j) =>
                                j === i ? { ...newCheck, timeoutMs: 300000 } : s,
                              ),
                              i,
                              true,
                            )
                          }
                        >
                          Replace with check
                        </Button>
                      </>
                    ) : null}
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      disabled={full}
                      data-review-action={issue?.field === "after" && !full ? "" : undefined}
                      onClick={() => insert(newCheck, n)}
                    >
                      <ListChecks />
                      Add check after
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="ml-auto"
                      onClick={() => {
                        select(undefined);
                        list.current?.children[i]?.querySelector("button")?.focus();
                      }}
                    >
                      Done
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          );
        })}
      </ol>
      {pointer ? (
        <label className="flex items-start gap-2 text-sm leading-5">
          <input
            className="mt-1 shrink-0"
            type="checkbox"
            checked={capture.physical}
            onChange={(e) => capture.setPhysical(e.currentTarget.checked)}
          />
          <span>
            Allow physical input during replay.
            <span className="block text-xs leading-5 text-muted-foreground">
              Clicks and drags depend on the recorded window layout. Review them again if you change
              the steps or profile.
            </span>
          </span>
        </label>
      ) : null}
      {full ? (
        <p className="text-xs text-muted-foreground">
          200 steps reached. Remove a step to add another.
        </p>
      ) : null}
      {confirmClear ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Clear all steps?
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="ml-auto"
            onClick={() => setConfirmClear(false)}
          >
            Cancel
          </Button>
          <Button type="button" size="sm" variant="destructive" onClick={capture.clearSteps}>
            Clear all
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-1">
          <Button
            type="button"
            size="sm"
            variant="soft"
            disabled={full}
            onClick={() => insert(newCheck)}
          >
            <Plus />
            Add check
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={full}
            onClick={() => insert({ kind: "click", target: { by: "button", label: "" } })}
          >
            Add click
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={full}
            onClick={() => insert({ kind: "press", key: "Enter" })}
          >
            Add key
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={full}
            onClick={() => insert({ kind: "input", text: "" })}
          >
            Add text
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={full}
            onClick={() => insert(signIn)}
          >
            Add browser sign-in
          </Button>
          <Button
            type="button"
            size="sm"
            className="ml-auto"
            variant="ghost"
            onClick={() => setConfirmClear(true)}
          >
            Clear steps
          </Button>
        </div>
      )}
    </fieldset>
  );
}

export function RecordingPanel({
  capture,
  app,
  disabled,
}: {
  capture: Recording;
  app: string;
  disabled: boolean;
}) {
  const { steps, phase, active, error } = capture;
  return (
    <section
      aria-label="Record actions"
      className="grid min-w-0 grid-cols-1 gap-3 rounded-xl border bg-card p-3 sm:p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold tabular-nums" role="status">
          {active ? (
            <span
              className={`size-2 rounded-full ${phase === "paused" ? "bg-muted-foreground" : "bg-destructive"}`}
            />
          ) : null}
          {phase === "starting"
            ? "Opening app…"
            : phase === "paused"
              ? "Paused"
              : active
                ? "Recording"
                : steps.length
                  ? "Recorded steps"
                  : "Test steps"}
          {active || steps.length ? " · " + steps.length : ""}
        </div>
        {active ? (
          <Button type="button" size="sm" variant="outline" onClick={() => void capture.stop()}>
            <Square />
            Stop recording
          </Button>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            {!steps.length ? (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={disabled || !macAppSchema.safeParse(app).success}
                onClick={() =>
                  capture.setSteps([{ kind: "click", target: { by: "button", label: "" } }])
                }
              >
                <Plus />
                Add click
              </Button>
            ) : null}
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={disabled || !macAppSchema.safeParse(app).success || steps.length >= 200}
              onClick={() => void capture.start(app)}
            >
              <CircleDot className="text-destructive" />
              {steps.length ? "Record more" : "Record"}
            </Button>
          </div>
        )}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {active
          ? "Use the selected app. Pause or stop from the floating controls. Recording ends after 10 minutes or 200 actions."
          : steps.length
            ? "Select a step to edit it or add a check. Leave passwords and private data out of saved examples."
            : "Capture clicks, drags, scrolling and shortcuts in this app only. Relay leaves typed text blank for review."}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {steps.length && !active ? <ReviewSteps capture={capture} disabled={disabled} /> : null}
    </section>
  );
}
export function ReplayPreview({ test }: { test: MacTest }) {
  const [cua, setCua] = useState(false);
  const [copied, setCopied] = useState("");
  const [failed, setFailed] = useState(false);
  const [block, setBlock] = useState(0);

  const available = supportsDesktopCua(test);
  const showCua = cua && available;
  const blocks = showCua ? desktopCuaBlocks(test) : [desktopTestSource(test)];
  const current = Math.min(block, blocks.length - 1);
  const source = blocks[current]!;
  return (
    <details className="min-w-0 rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-medium">
        {available ? "Preview E2E and CUA code" : "Preview E2E code"}
      </summary>
      <div className="mt-3 flex items-center gap-1">
        {!available ? (
          <span className="text-xs font-medium">E2E</span>
        ) : (
          ["E2E", "CUA"].map((name) => (
            <Button
              key={name}
              size="sm"
              type="button"
              aria-pressed={cua === (name === "CUA")}
              variant={cua === (name === "CUA") ? "secondary" : "ghost"}
              onClick={() => {
                setCua(name === "CUA");
                setBlock(0);
                setFailed(false);
              }}
            >
              {name}
            </Button>
          ))
        )}
        <Button
          className="ml-auto"
          size="sm"
          variant="outline"
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(source);
              setCopied(source);
              setFailed(false);
            } catch {
              setFailed(true);
            }
          }}
        >
          {copied === source ? <Check /> : <Copy />}
          {copied === source ? "Copied" : "Copy code"}
        </Button>
      </div>
      <p className="my-2 text-xs leading-5 text-muted-foreground">
        {showCua
          ? "Use one block at a time in the same CUA session. Check the app window and wait for each result before continuing."
          : test.isolatedProfile
            ? "Run this test with the E2E driver in your project. The temporary profile applies only to the desktop app."
            : "Run this test in Relay or with E2E from the project folder."}
      </p>
      {showCua ? (
        <div className="flex items-center justify-between mb-2">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={!current}
            onClick={() => setBlock(current - 1)}
          >
            Previous
          </Button>
          <span className="text-xs tabular-nums">
            Block {current + 1} of {blocks.length}
          </span>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={current === blocks.length - 1}
            onClick={() => setBlock(current + 1)}
          >
            Next block
          </Button>
        </div>
      ) : null}
      {failed ? <p role="alert">Select the code below to copy it manually.</p> : null}
      <pre className="max-h-64 overflow-auto rounded-lg bg-muted p-3 text-xs leading-5 select-text">
        {source}
      </pre>
    </details>
  );
}
