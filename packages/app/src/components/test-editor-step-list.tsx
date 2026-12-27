/** @jsxImportSource react */
import type { AppMapScenarioTest } from "@relay/protocol";
import type { PlanPlatform } from "@relay/product/test-route-platforms";
import { Button } from "@relay/ui-react/components/button";
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
} from "@relay/ui-react/components/dropdown-menu";
import { ChevronDown, ChevronRight, Circle, CircleAlert, LoaderCircle, Plus } from "lucide-react";
import { useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { VerificationPhoneDialog, type PhonePause } from "./test-editor-verification-phone";
import { EmptyState } from "./product-patterns";
import { TestEditorRoutes } from "./test-editor-routes";
import { stepReadinessLabel, type StepEntry } from "./test-editor-step";
import { LatestRunBanner, StepOutcomeMark } from "../routes/test-step-outcomes";

function branchLabel(placement: StepEntry["placement"]): string {
  if (placement?.branch === "then") return "Then branch";
  if (placement?.branch === "else") return "Else branch";
  if (placement?.branch === "steps") return "Repeated steps";
  return "Main path";
}

function uniquePlatformBlockNotice(
  blockers: Readonly<Record<string, string>> | undefined,
): string | undefined {
  const reasons = [...new Set(Object.values(blockers ?? {}))];
  if (!reasons.length) return undefined;
  return `Compile fails closed on the recorded route: ${reasons.join("; ")}`;
}

export function TestEditorStepOutline({
  test,
  displayTitles,
  recordedPlatforms,
  routePlatformBlockers,
  stepPlatformBlockers,
  originEvidenceMissing,
  entries,
  selectedStepId,
  busy,
  draggedStepId,
  onAdd,
  onAddCheckpoint,
  onAddVerification,
  recordSteps,
  onSelect,
  onMove,
  onDrop,
  selectedEditor,
  showDetails = false,
  headerAside,
}: {
  test: AppMapScenarioTest;
  displayTitles?: Readonly<Record<string, string>>;
  recordedPlatforms?: readonly PlanPlatform[];
  routePlatformBlockers?: Partial<Record<PlanPlatform, string>>;
  stepPlatformBlockers?: Readonly<Record<string, string>>;
  originEvidenceMissing?: string;
  entries: readonly StepEntry[];
  selectedStepId?: string;
  busy: boolean;
  draggedStepId: RefObject<string | undefined>;
  onAdd(): void;
  onAddCheckpoint(): void;
  onAddVerification?(binding: PhonePause): void;
  recordSteps?: { onRecord(): void; disabled: boolean; pending: boolean };
  onSelect(stepId: string): void;
  onMove(entry: StepEntry, delta: -1 | 1): void;
  onDrop(entry: StepEntry, after: boolean): void;
  selectedEditor?: ReactNode;
  showDetails?: boolean;
  headerAside?: ReactNode;
}) {
  const [verificationOpen, setVerificationOpen] = useState(false);
  const compileBlockNotice = uniquePlatformBlockNotice(stepPlatformBlockers);
  const readinessOf = (entry: StepEntry) =>
    stepReadinessLabel(entry.step, {
      productName: test.name,
      originEvidenceMissing,
      platformBlocker: stepPlatformBlockers?.[entry.step.id],
    })
      .split(" · ")[0]!
      .replace(/^Ready$/, "")
      .replace(/^Needs setup$/, "Needs setup to run");
  return (
    <section className="min-w-0" aria-labelledby="test-steps-title">
      {/* Narrow windows name the list (and show save state) in the view switcher bar. */}
      <div className="flex min-h-8 items-center justify-between gap-2 pl-3 @max-[52rem]/editor:hidden">
        <h2 id="test-steps-title" className="text-sm font-semibold @max-[52rem]/editor:sr-only">
          Steps{" "}
          <span className="ml-1.5 rounded-md bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">
            {entries.length}
          </span>
        </h2>
        {headerAside ? <div className="flex items-center gap-1">{headerAside}</div> : null}
      </div>
      <LatestRunBanner
        stepTitle={(stepId) =>
          displayTitles?.[stepId] ?? entries.find((entry) => entry.step.id === stepId)?.step.intent
        }
      />
      {entries.length ? (
        <ol className="mt-3 grid list-none divide-y divide-border p-0 @max-[52rem]/editor:mt-0">
          {entries.map((entry) => (
            <li key={entry.step.id} style={{ "--step-depth": entry.depth } as CSSProperties}>
              <div
                id={`test-step-${entry.step.id}`}
                className="relative grid min-h-14 min-w-0 grid-cols-1 items-stretch group bg-transparent transition-colors hover:bg-muted/40 data-[selected=true]:bg-muted/40"
                data-selected={selectedStepId === entry.step.id}
                draggable={!busy}
                tabIndex={0}
                onDragStart={() => {
                  draggedStepId.current = entry.step.id;
                }}
                onDragEnd={() => {
                  draggedStepId.current = undefined;
                }}
                onDragOver={(event) => {
                  if (draggedStepId.current && entry.siblingIds.includes(draggedStepId.current))
                    event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  onDrop(entry, event.clientY > bounds.top + bounds.height / 2);
                }}
                onKeyDown={(event) => {
                  if (!event.altKey || busy) return;
                  if (event.key === "ArrowUp" || event.key === "ArrowDown") {
                    event.preventDefault();
                    onMove(entry, event.key === "ArrowUp" ? -1 : 1);
                  }
                }}
              >
                {selectedStepId === entry.step.id ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-2 left-0 w-0.5 rounded-full bg-brand"
                  />
                ) : null}
                <button
                  className="grid min-h-14 min-w-0 grid-cols-[20px_minmax(0,1fr)_auto_12px] items-center gap-2.5 border-0 bg-transparent px-3 py-3 text-left text-inherit focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  type="button"
                  onClick={() => onSelect(entry.step.id)}
                  aria-pressed={selectedStepId === entry.step.id}
                  aria-expanded={selectedStepId === entry.step.id && Boolean(selectedEditor)}
                >
                  <span className="text-center text-xs tabular-nums text-muted-foreground">
                    {entry.number}
                  </span>
                  <span className="min-w-0">
                    <strong className="block overflow-hidden text-sm font-medium break-words">
                      {displayTitles?.[entry.step.id] ?? entry.step.intent}
                    </strong>
                    {(() => {
                      const readiness = readinessOf(entry);
                      // A step that can't run yet blocks the whole Test; say so in warning tone.
                      return (
                        <small className="mt-0.5 flex items-center gap-1 overflow-hidden text-xs text-muted-foreground break-words empty:hidden">
                          {entry.placement ? `${branchLabel(entry.placement)} · ` : ""}
                          {readiness ? (
                            <span className="inline-flex items-center gap-1 text-warning-foreground">
                              <CircleAlert className="size-3 shrink-0" aria-hidden="true" />
                              {readiness}
                            </span>
                          ) : null}
                        </small>
                      );
                    })()}
                  </span>
                  {/* A past pass means nothing once the step needs setup again. */}
                  {readinessOf(entry) ? <span /> : <StepOutcomeMark stepId={entry.step.id} />}
                  <ChevronRight
                    className={`size-3.5 text-muted-foreground ${selectedStepId === entry.step.id && selectedEditor ? "rotate-90" : ""}`}
                    aria-hidden="true"
                  />
                </button>
              </div>
              {selectedStepId === entry.step.id ? selectedEditor : null}
            </li>
          ))}
        </ol>
      ) : (
        <EmptyState
          title="This test has no steps"
          detail="Record this test again to give Relay steps to repeat."
        />
      )}
      <div className="mt-2 flex flex-wrap items-center gap-1 px-1">
        <DropdownMenu>
          <DropdownMenuTrigger
            render={<Button size="sm" variant="ghost" disabled={busy || recordSteps?.pending} />}
          >
            {recordSteps?.pending ? (
              <>
                <LoaderCircle
                  className="animate-spin motion-reduce:animate-none"
                  aria-hidden="true"
                />
                Starting recording…
              </>
            ) : (
              <>
                <Plus aria-hidden="true" /> Add step <ChevronDown aria-hidden="true" />
              </>
            )}
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {recordSteps ? (
              <DropdownMenuItem
                disabled={recordSteps.disabled}
                onClick={() => recordSteps.onRecord()}
              >
                <Circle className="fill-destructive text-destructive" aria-hidden="true" />
                {recordSteps.pending ? "Starting…" : "Record more steps"}
              </DropdownMenuItem>
            ) : null}
            <DropdownMenuItem onClick={onAdd}>Write a step</DropdownMenuItem>
            <DropdownMenuItem onClick={onAddCheckpoint}>Add a check</DropdownMenuItem>
            {onAddVerification && (
              <DropdownMenuItem onClick={() => setVerificationOpen(true)}>
                Phone verification
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        {verificationOpen && onAddVerification && (
          <VerificationPhoneDialog
            busy={busy}
            onClose={() => setVerificationOpen(false)}
            onSave={onAddVerification}
          />
        )}
      </div>
      {showDetails ? (
        <details className="mt-5 text-sm text-muted-foreground">
          <summary className="cursor-pointer py-2">Platform availability</summary>
          <div className="pt-3">
            <TestEditorRoutes
              test={test}
              recordedPlatforms={recordedPlatforms}
              routePlatformBlockers={routePlatformBlockers}
            />
            {compileBlockNotice ? (
              <p className="mt-2 text-xs leading-snug text-muted-foreground">
                {compileBlockNotice}
              </p>
            ) : null}
          </div>
        </details>
      ) : null}
    </section>
  );
}
