import { useEffect, useRef, useState } from "react";
import {
  CircleDot,
  Copy,
  Square,
  X,
  Check,
  MousePointer2,
  Keyboard,
  ArrowDownUp,
  AlertTriangle,
} from "lucide-react";
import { Button } from "@relay/ui-react/components/button";
import { Input } from "@relay/ui-react/components/input";
import {
  desktopKeys,
  desktopLocatorKinds,
  desktopTestSource,
  desktopCuaBlocks,
  recordedCursorChat,
  requiresPointer,
  macAppSchema,
  type DesktopRecorder,
  type DesktopStep,
  type MacTest,
} from "@relay/protocol";
import { SelectField } from "../components/filter-select";

type Draft = DesktopStep | { kind: "gap" };
const labels = {
  id: "Test ID",
  button: "Button",
  textbox: "Text field",
  checkbox: "Checkbox",
  menuitem: "Menu item",
  combobox: "Combo box",
  link: "Link",
  radio: "Radio button",
  heading: "Heading",
  text: "Text",
};
export const controls = desktopLocatorKinds.map((value) => ({ value, label: labels[value] }));

export function useDesktopRecording(recorder?: DesktopRecorder) {
  const [steps, setSteps] = useState<Draft[]>([]);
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
      } else setPhase(event.kind);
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
    setSteps,
    error,
    phase,
    active: phase !== "stopped",
    start,
    stop,
    physical,
    setPhysical,
  };
}

function EditStep({
  step,
  index,
  change,
}: {
  step: Draft;
  index: number;
  change: (value: Draft) => void;
}) {
  const id = "Step " + (index + 1);
  if (step.kind === "gap")
    return (
      <span className="flex items-center gap-2 text-sm text-destructive">
        <AlertTriangle className="size-4 shrink-0" />
        Private or unsupported action. Remove to omit it.
      </span>
    );
  if (step.kind === "click") {
    const target = step.target;
    return (
      <div className="flex min-w-0 flex-1 items-center gap-2">
        <MousePointer2 aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <SelectField
          label={id + " control"}
          className="shrink-0 [&_label]:sr-only"
          value={target.by}
          options={
            target.by === "point" ? [{ value: "point", label: "Position" }, ...controls] : controls
          }
          onValueChange={(value) => {
            const by = desktopLocatorKinds.find((k) => k === value);
            if (by)
              change({
                kind: "click",
                target: { by, label: target.by === "point" ? "" : target.label },
              });
          }}
        />
        {target.by === "point" ? (
          <span className="text-xs tabular-nums">
            x {target.x} · y {target.y}
          </span>
        ) : (
          <Input
            aria-label={id + " label"}
            autoComplete="off"
            value={target.label}
            maxLength={256}
            onChange={(e) =>
              change({ ...step, target: { ...target, label: e.currentTarget.value } })
            }
          />
        )}
      </div>
    );
  }
  if (step.kind === "input")
    return (
      <>
        <Keyboard aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <Input
          aria-label={id + " example text"}
          autoComplete="off"
          maxLength={512}
          value={step.text}
          placeholder="Enter non-sensitive test text"
          onChange={(e) => change({ ...step, text: e.currentTarget.value })}
        />
      </>
    );
  if (step.kind === "press")
    return (
      <>
        <Keyboard aria-hidden="true" className="size-4 text-muted-foreground" />
        Press
        <SelectField
          value={step.key}
          label={id + " key"}
          className="[&_label]:sr-only"
          options={desktopKeys.map((value) => ({ label: value, value }))}
          onValueChange={(value) => {
            const key = desktopKeys.find((k) => k === value);
            if (key) change({ ...step, key });
          }}
        />
      </>
    );
  return (
    <>
      <ArrowDownUp aria-hidden="true" className="size-4 text-muted-foreground" />
      Scroll {step.direction}
    </>
  );
}

export function RecordingPanel({
  capture,
  app,
  disabled,
}: {
  capture: ReturnType<typeof useDesktopRecording>;
  app: string;
  disabled: boolean;
}) {
  const { steps, setSteps, phase, active, error } = capture;
  const pointer = requiresPointer(steps);
  return (
    <section aria-label="Record actions" className="grid gap-3 rounded-xl border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-semibold tabular-nums" role="status">
          {active ? <span className="size-2 rounded-full bg-destructive" /> : null}
          {phase === "starting"
            ? "Opening app…"
            : phase === "paused"
              ? "Paused"
              : active
                ? "Recording"
                : steps.length
                  ? "Recorded actions"
                  : "Record your actions"}
          {active || steps.length ? " · " + steps.length : ""}
        </div>
        {active ? (
          <Button type="button" size="sm" variant="outline" onClick={() => void capture.stop()}>
            <Square />
            Stop recording
          </Button>
        ) : (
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
        )}
      </div>
      <p className="text-xs leading-5 text-muted-foreground">
        {active
          ? "Use the selected app. Pause or stop from the floating controls. Recording ends after 10 minutes or 200 actions."
          : steps.length
            ? "Check the controls before replay. Example text is saved in the test. Leave out passwords and private data."
            : "Records clicks, scrolling and common shortcuts in this app only. Add example text during review. Typed characters are never recorded."}
      </p>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      {steps.length && !active ? (
        <fieldset disabled={disabled} className="grid min-w-0 gap-2">
          <ol className="max-h-72 min-w-0 divide-y overflow-auto">
            {steps.map((step, i) => (
              <li key={i} className="flex min-w-0 items-center gap-2 py-2 text-sm">
                <span className="w-5 shrink-0 text-xs text-muted-foreground tabular-nums">
                  {i + 1}
                </span>
                <EditStep
                  step={step}
                  index={i}
                  change={(next) => setSteps((items) => items.map((s, j) => (j === i ? next : s)))}
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="ml-auto shrink-0"
                  aria-label={"Remove step " + (i + 1)}
                  onClick={() => {
                    setSteps((items) => items.filter((_, j) => j !== i));
                    capture.setPhysical(false);
                  }}
                >
                  <X />
                </Button>
              </li>
            ))}
          </ol>
          {steps.some((s) => s.kind === "gap" || (s.kind === "input" && !s.text)) ? (
            <p role="status" className="text-xs text-destructive">
              Fill in example text and remove unsupported actions before saving.
            </p>
          ) : null}
          {pointer ? (
            <label className="flex items-start gap-2 text-sm">
              <input
                className="mt-1"
                type="checkbox"
                checked={capture.physical}
                onChange={(e) => capture.setPhysical(e.currentTarget.checked)}
              />
              Allow physical input during replay. Position clicks can miss if the window changes.
              Replace them with named controls when possible.
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={steps.length >= 200}
              onClick={() => setSteps((s) => [...s, { kind: "press", key: "Enter" }])}
            >
              Add key
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={steps.length >= 200}
              onClick={() => setSteps((s) => [...s, { kind: "input", text: "" }])}
            >
              Add text
            </Button>
            <Button
              type="button"
              size="sm"
              className="ml-auto"
              variant="ghost"
              onClick={() => {
                setSteps([]);
                capture.setPhysical(false);
              }}
            >
              Clear steps
            </Button>
          </div>
        </fieldset>
      ) : null}
    </section>
  );
}

export function ReplayPreview({ test }: { test: MacTest }) {
  const [cua, setCua] = useState(false);
  const [copied, setCopied] = useState("");
  const [failed, setFailed] = useState(false);
  const [block, setBlock] = useState(0);
  const chat = recordedCursorChat(test);
  const blocks = cua ? desktopCuaBlocks(test) : [desktopTestSource(test)];
  const current = Math.min(block, blocks.length - 1);
  const source = blocks[current]!;
  return (
    <details className="min-w-0 rounded-xl border bg-card p-4 text-sm">
      <summary className="cursor-pointer font-medium">Preview E2E and CUA code</summary>
      <div className="mt-3 flex items-center gap-1">
        {["E2E", "CUA"].map((name) => (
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
        ))}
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
        {chat
          ? cua
            ? "Run node driver/launch-cua.mjs in the saved project for a fresh profile. Use one block per call and approve login in the browser."
            : "Replay opens a temporary profile. Approve login in your browser. This sends one real message in a local scratch chat and checks the exact reply."
          : cua
            ? "Use one block per call in the same CUA session. Check the current app window before continuing."
            : "Relay opens a fresh copy for replay. The app may still share saved data."}
      </p>
      {cua ? (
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
