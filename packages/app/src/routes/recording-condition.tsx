/** @jsxImportSource react */
import { useState, type FormEvent, type KeyboardEvent } from "react";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from "@relay/ui-react/components/dialog";
import { Button } from "@relay/ui-react/components/button";
import { Field, FieldLabel } from "@relay/ui-react/components/field";
import { Input } from "@relay/ui-react/components/input";
import { ListChecks } from "lucide-react";
import { projectError } from "@relay/product/errors";
import type { RecordingCondition as Condition } from "../data/recording-product-service";

function moveChoice(event: KeyboardEvent<HTMLDivElement>) {
  const delta =
    event.key === "ArrowRight" || event.key === "ArrowDown"
      ? 1
      : event.key === "ArrowLeft" || event.key === "ArrowUp"
        ? -1
        : 0;
  if (!delta) return;
  const choices = [
    ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
      'button[role="radio"]:not([disabled])',
    ),
  ];
  const current = choices.findIndex((choice) => choice === event.target);
  if (current < 0) return;
  event.preventDefault();
  const next = choices[(current + delta + choices.length) % choices.length]!;
  next.focus();
  next.click();
}

const WAIT_CHOICES = [30, 60, 120, 300] as const;
const PAUSE_CHOICES = [5, 10, 30, 60] as const;

/** Give an assertion timeout its form context without exposing runner syntax.
 * Connection, ownership and other failures keep their product recovery. */
export function conditionFailureMessage(condition: Condition, error: unknown): string {
  const detail = projectError(error).detail;
  if (!condition.text || !detail.includes(condition.text)) return detail;
  if (/not visible after|not found on screen|wait-for: timed out waiting for/iu.test(detail))
    return `“${condition.text}” wasn’t found. Check the text on screen and try again.`;
  if (/still visible after/iu.test(detail))
    return `“${condition.text}” is still on screen. Try again when it disappears.`;
  return detail;
}

/**
 * Slow results (an image, a video, a model's answer) need "wait until this
 * shows up", not a fixed pause. Added while recording, it runs on the live
 * page right away, so the person sees that it holds before saving.
 */
export function RecordingCondition({
  open,
  onOpenChange,
  disabled,
  pending,
  error,
  onSubmit,
  suggestions = [],
}: {
  open: boolean;
  onOpenChange(open: boolean): void;
  disabled: boolean;
  pending: boolean;
  error?: string;
  onSubmit(condition: Condition): void;
  /** Text visible on the page right now. */
  suggestions?: readonly string[];
}) {
  const [kind, setKind] = useState<Condition["kind"]>("check");
  const [text, setText] = useState("");
  const [seconds, setSeconds] = useState<number>(60);
  const [pause, setPause] = useState<number>(10);
  const label = (value: number) =>
    value < 60 ? `${value} seconds` : `${value / 60} minute${value > 60 ? "s" : ""}`;
  function submit(event: FormEvent) {
    event.preventDefault();
    if ((kind !== "pause" && !text.trim()) || pending || disabled) return;
    onSubmit({
      kind,
      text: text.trim(),
      timeoutMs: (kind === "check" ? 10 : kind === "pause" ? pause : seconds) * 1000,
    });
  }
  const choice = (active: boolean) =>
    `rounded-full border px-3 py-1 text-sm transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring ${
      active
        ? "border-brand bg-brand-soft text-foreground"
        : "border-border text-muted-foreground hover:border-brand/40 hover:text-foreground"
    } disabled:cursor-wait disabled:opacity-60`;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (pending) return;
        if (next && !error) {
          setText("");
          setKind("check");
          setSeconds(60);
          setPause(10);
        }
        onOpenChange(next);
      }}
    >
      <DialogTrigger
        render={
          <Button
            variant="ghost"
            size="sm"
            disabled={disabled}
            title="Check a result or wait for a change"
          >
            <ListChecks aria-hidden="true" /> Add check or wait
          </Button>
        }
      />
      <DialogContent showCloseButton={false}>
        <DialogTitle>Add check or wait</DialogTitle>
        <DialogDescription>
          {kind === "check"
            ? "Relay checks that the text is visible now and every time the test runs."
            : kind === "pause"
              ? "Pause for a fixed time before the next step."
              : kind === "gone"
                ? "Continue when the text or control disappears."
                : "Continue when the text or control appears."}
        </DialogDescription>
        <form className="grid gap-4" onSubmit={submit}>
          <div
            className="flex flex-wrap gap-2"
            role="radiogroup"
            onKeyDown={moveChoice}
            aria-label="Step type"
          >
            {(
              [
                ["check", "Check it is on screen"],
                ["wait", "Wait until it appears"],
                ["gone", "Wait until it’s gone"],
                ["pause", "Just wait"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={kind === value}
                tabIndex={kind === value ? 0 : -1}
                disabled={pending}
                className={choice(kind === value)}
                onClick={() => setKind(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {kind === "pause" ? (
            <div className="grid gap-2">
              <span className="text-sm font-medium">Wait for</span>
              <div
                className="flex flex-wrap gap-2"
                role="radiogroup"
                onKeyDown={moveChoice}
                aria-label="Wait for"
              >
                {PAUSE_CHOICES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={pause === value}
                    tabIndex={pause === value ? 0 : -1}
                    disabled={pending}
                    className={choice(pause === value)}
                    onClick={() => setPause(value)}
                  >
                    {label(value)}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted-foreground">
                Waiting for a visible result lets the test continue as soon as the app is ready.
              </p>
            </div>
          ) : (
            <Field>
              <FieldLabel htmlFor="condition-text">Text on screen</FieldLabel>
              <Input
                id="condition-text"
                value={text}
                onChange={(event) => setText(event.currentTarget.value)}
                placeholder={kind === "gone" ? "For example, Generating" : "For example, Download"}
                maxLength={200}
                autoComplete="off"
                autoFocus
                disabled={pending}
              />
              <p className="text-xs text-muted-foreground">
                {kind === "gone"
                  ? "Choose text that disappears when the app is ready."
                  : "Choose text unique to this result. The same words in an earlier result can also match."}
              </p>
              {suggestions.length ? (
                <div className="mt-1 flex flex-wrap gap-1.5" aria-label="On screen now">
                  {suggestions.map((value) => (
                    <button
                      key={value}
                      type="button"
                      disabled={pending}
                      className={`${choice(text === value)} max-w-full break-words`}
                      aria-pressed={text === value}
                      onClick={() => setText(value)}
                    >
                      {value}
                    </button>
                  ))}
                </div>
              ) : null}
            </Field>
          )}
          {kind === "wait" || kind === "gone" ? (
            <div className="grid gap-2">
              <span className="text-sm font-medium">Give up after</span>
              <div
                className="flex flex-wrap gap-2"
                role="radiogroup"
                onKeyDown={moveChoice}
                aria-label="Give up after"
              >
                {WAIT_CHOICES.map((value) => (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={seconds === value}
                    tabIndex={seconds === value ? 0 : -1}
                    disabled={pending}
                    className={choice(seconds === value)}
                    onClick={() => setSeconds(value)}
                  >
                    {label(value)}
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          {error ? (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center justify-end gap-2.5">
            <DialogClose
              render={
                <Button variant="ghost" disabled={pending}>
                  Cancel
                </Button>
              }
            />
            <Button
              type="submit"
              disabled={(kind !== "pause" && !text.trim()) || pending || disabled}
            >
              {pending ? (kind === "check" ? "Checking…" : "Waiting…") : "Add step"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
