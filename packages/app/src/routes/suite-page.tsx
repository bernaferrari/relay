import { useSuitePlan } from "./use-suite-plan";
/** @jsxImportSource react */

import { FieldError } from "@relay/ui-react/components/field";
import { Button } from "@relay/ui-react/components/button";

import { Checkbox } from "@relay/ui-react/components/checkbox";

import { Link, getRouteApi, useRouteContext } from "@tanstack/react-router";
import { Play, RotateCcw } from "lucide-react";
import { useState } from "react";
import { LibraryPage, PageHeader } from "../components/page-layout";
import { EmptyState, RecoveryState } from "../components/product-patterns";
import { RunConfigurationComposer } from "../components/run-configuration-composer";
import { PlanDailySchedule } from "./plan-daily-schedule";
import { PlanChecklist } from "./plan-checklist";
import { PlanInputUsageWarnings } from "./plan-input-usage-warnings";
import { PlanEditDialog, PlanHeaderActions, PlanRemoveDialog } from "./plan-edit-dialog";
import { PageLoading } from "./recording-shared";
import { friendlySuiteIssue, summarizeSuiteSetup } from "../data/suite-preflight-copy";
import { productLinkClassName } from "../lib/class-names";

const routeApi = getRouteApi("/apps/$appId/suites/$suiteId");

// Start with one setup so a saved Plan cannot unexpectedly launch every
// device, account, and data combination at once.
export const defaultPlanExecutionMode = "pilot" as const;

export function planRunCountLabel(input: {
  blockers: number;
  plannedCases: number;
  executionMode: "pilot" | "all";
}): string {
  if (input.blockers > 0) return "Setup needed before running";
  if (input.plannedCases <= 1) return "Every test runs once";
  if (input.executionMode === "all")
    return `Every test runs with ${input.plannedCases} combinations`;
  return `One combination first, then ${input.plannedCases - 1} more when you continue`;
}

export function SuitePage() {
  const { suiteProfileService } = useRouteContext({ from: "__root__" });
  const { appId, suiteId } = routeApi.useParams();
  const [editOpen, setEditOpen] = useState(false);
  const [removeOpen, setRemoveOpen] = useState(false);
  const [executionMode, setExecutionMode] = useState<"pilot" | "all">(defaultPlanExecutionMode);
  const plan = useSuitePlan(appId, suiteId, executionMode);
  const value = plan.suite.data;
  const { unfinishedBatchId } = plan;

  return (
    <LibraryPage>
      {plan.suite.isPending ? <PageLoading label="Loading plan…" /> : null}
      {plan.suite.error ? (
        <RecoveryState
          layout="centered"
          title="This plan is unavailable"
          detail="Relay could not load this plan. Try again."
          action={
            <Button variant="outline" onClick={() => void plan.suite.refetch()}>
              <RotateCcw aria-hidden="true" /> Try again
            </Button>
          }
        />
      ) : null}
      {!plan.suite.isPending && !plan.suite.error && !value ? (
        <EmptyState
          title="Plan not found"
          detail="It may have been removed from this app."
          action={
            <Link className={productLinkClassName} to="/tests" search={{ view: "plans" }}>
              Back to plans
            </Link>
          }
        />
      ) : null}
      {value ? (
        <>
          <PageHeader
            crumbs={[{ label: "Tests", to: "/tests" }, { label: value.name }]}
            title={value.name}
            description={[
              `${value.tests.length} ${value.tests.length === 1 ? "test" : "tests"}`,
              value.appName,
            ]
              .filter(Boolean)
              .join(" · ")}
            actions={
              <PlanHeaderActions
                onEdit={() => setEditOpen(true)}
                onRemove={() => setRemoveOpen(true)}
              />
            }
          />

          <PlanInputUsageWarnings issues={plan.unusedInputs} tests={value.tests} appId={appId} />

          <div className="mt-6 grid min-w-0 items-start gap-6 min-[1100px]:grid-cols-[minmax(0,1fr)_22rem]">
            <PlanChecklist
              appId={appId}
              suiteId={suiteId}
              tests={value.tests}
              scheduleIds={plan.planSchedules.data?.map((item) => item.id)}
            />

            <section
              id="suite-run-setup"
              className="min-w-0 rounded-xl border border-border bg-card p-4"
              aria-labelledby="suite-environment-title"
            >
              <RunConfigurationComposer
                variant="plain"
                title={<span id="suite-environment-title">Run setup</span>}
                configuration={{
                  frozen: false,
                  values: {
                    targetProfileId: plan.selectedProfileIds[0],
                    targetName: plan.environments.data?.find(
                      (item) => item.id === plan.selectedProfileIds[0],
                    )?.name,
                    dataSetName: value.variableIds.length
                      ? `${value.variableIds.length} saved data sets`
                      : undefined,
                  },
                  blockers: plan.selectedProfileIds.length
                    ? [
                        ...(plan.configuration.targetUnavailable
                          ? [
                              {
                                id: "target",
                                label: "Device or browser unavailable",
                                detail: "Choose another device or browser to continue.",
                              },
                            ]
                          : []),
                        ...plan.missingAccountBlockers.map((blocker) => ({
                          id: blocker.code,
                          label: "Accounts are missing",
                          detail: blocker.message,
                        })),
                      ]
                    : [],
                  validated: Boolean(
                    plan.preview.data &&
                    !plan.previewBlockers.length &&
                    !plan.unusedInputs.length &&
                    plan.preview.data.execution?.capacity !== "unavailable",
                  ),
                }}
                targetOptions={plan.environments.data?.map((item) => ({
                  id: item.id,
                  label: item.name,
                  platform: item.platform,
                  detail: item.target.name === item.name ? undefined : item.target.name,
                }))}
                multipleTargets
                loading={plan.configuration.loading}
                error={plan.scope.error ?? plan.configuration.error}
                onRetry={plan.scope.error ? plan.scope.retry : plan.configuration.retry}
                selection={plan.configuration.selection}
                onSelectionChange={plan.configuration.setSelection}
                pairedWorkspaceLabel={
                  plan.paired.workspace.rows.length
                    ? `Use saved workspace · ${plan.paired.workspace.rows.length} paired configurations`
                    : undefined
                }
              />
              {plan.configuration.selection.usePairedWorkspace ? (
                <div className="mt-3 overflow-hidden rounded-lg border border-border">
                  <table className="w-full table-fixed text-left text-xs [&_td]:wrap-anywhere">
                    <caption className="px-3 py-2 text-left font-medium text-foreground">
                      Selected configurations
                    </caption>
                    <thead className="bg-muted/40 text-muted-foreground">
                      <tr>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Browser or device
                        </th>
                        <th scope="col" className="px-3 py-2 font-medium">
                          Sign-in
                        </th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {plan.paired.workspace.rows.map((row) => (
                        <tr key={row.id}>
                          <td className="px-3 py-2">
                            {row.browserName} · {row.engine ?? "chromium"}
                          </td>
                          <td className="px-3 py-2">
                            {row.accountName ??
                              (row.signedOutAttested ? "Signed out" : "Choose a sign-in")}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}
              {plan.plannedCases > 1 ? (
                <>
                  {plan.unusedInputs.length ? (
                    <p className="mt-5 border-t border-border pt-4 text-xs leading-relaxed text-muted-foreground">
                      Connect your prompts before running these combinations.
                    </p>
                  ) : null}
                  <label className="mt-5 flex cursor-pointer items-start gap-3 border-t border-border pt-4 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={executionMode === "pilot"}
                      onCheckedChange={(checked) => setExecutionMode(checked ? "pilot" : "all")}
                    />
                    <span className="grid gap-0.5">
                      <span className="font-medium">Try one combination first</span>
                      <span className="text-xs text-muted-foreground">
                        Recommended. If it passes, run the other {plan.plannedCases - 1}.
                      </span>
                    </span>
                  </label>
                </>
              ) : null}
              {(plan.selectedProfileIds.length && plan.preview.data) ||
              plan.missingAccountBlockers.length ? (
                <div
                  className={`mt-4 grid gap-1 rounded-lg border p-3 text-xs ${
                    plan.previewBlockers.length
                      ? "border-border bg-muted/30"
                      : "border-border bg-muted/30"
                  }`}
                  role="status"
                >
                  {plan.previewBlockers.length ? (
                    <strong className="font-semibold text-foreground">
                      Setup needed before running
                    </strong>
                  ) : null}
                  {plan.preview.data && !plan.previewBlockers.length ? (
                    <span className="text-muted-foreground">
                      {value.tests.length} {value.tests.length === 1 ? "test" : "tests"}
                      {plan.plannedCases > 1 ? ` × ${plan.plannedCases} combinations` : ""} ={" "}
                      {plan.preview.data.checkCount}{" "}
                      {plan.preview.data.checkCount === 1 ? "run" : "runs"}
                      {plan.preview.data.expectedScreenshots === undefined
                        ? ""
                        : ` · about ${plan.preview.data.expectedScreenshots} screenshots to review`}
                    </span>
                  ) : null}
                  {!plan.previewBlockers.length && plan.preview.data?.execution?.detail ? (
                    <details className="mt-2 text-muted-foreground">
                      <summary className="cursor-pointer py-1">How Relay will run it</summary>
                      <p className="mt-1 leading-5">{plan.preview.data.execution.detail}</p>
                    </details>
                  ) : null}
                  {plan.previewBlockers.slice(0, 1).map((blocker) => (
                    <p
                      className="text-sm leading-6 text-foreground"
                      key={`${blocker.code}:${"suiteCellId" in blocker ? blocker.suiteCellId : "suite"}`}
                    >
                      {friendlySuiteIssue(
                        blocker.message,
                        plan.environments.data?.map((item) => ({
                          id: item.targetId,
                          name: item.name,
                        })),
                      )}
                    </p>
                  ))}
                  {plan.previewBlockers.length ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {plan.selectedProfileIds.length === 1 ? (
                        <Button
                          nativeButton={false}
                          variant="outline"
                          size="sm"
                          render={
                            plan.selectedEnvironment &&
                            plan.selectedEnvironment.platform !== "browser" ? (
                              <Link
                                to="/devices/$deviceId"
                                params={{ deviceId: plan.selectedEnvironment.targetId }}
                              />
                            ) : (
                              <Link
                                to="/environments/$profileId"
                                params={{ profileId: plan.selectedProfileIds[0]! }}
                              />
                            )
                          }
                        >
                          Open selected setup
                        </Button>
                      ) : (
                        <Button
                          nativeButton={false}
                          variant="outline"
                          size="sm"
                          render={<Link to="/devices" />}
                        >
                          Open devices &amp; browsers
                        </Button>
                      )}
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={plan.preview.isFetching}
                        onClick={() => void plan.preview.refetch()}
                      >
                        {plan.preview.isFetching ? "Checking…" : "Recheck setup"}
                      </Button>
                    </div>
                  ) : null}
                  {plan.previewBlockers.length > 1 ? (
                    <details className="mt-2 text-muted-foreground">
                      <summary className="cursor-pointer py-1">Other setup issues</summary>
                      <ul className="mt-2 grid gap-2 text-sm leading-6">
                        {summarizeSuiteSetup(
                          plan.previewBlockers.slice(1).map((blocker) => blocker.message),
                        ).map((message) => (
                          <li key={message}>{message}</li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                </div>
              ) : null}
              {plan.preview.error ? (
                <FieldError>
                  {plan.preview.error instanceof Error
                    ? plan.preview.error.message
                    : "Relay could not check this plan."}
                </FieldError>
              ) : null}
              <div className="mt-5 grid gap-3 border-t border-border pt-4">
                {plan.runHint ? (
                  <p
                    className={`text-sm leading-5 ${plan.runHint.tone === "error" ? "text-destructive" : "text-muted-foreground"}`}
                    role={plan.runHint.tone === "error" ? "alert" : "status"}
                  >
                    {plan.runHint.message}
                  </p>
                ) : null}
                {unfinishedBatchId ? (
                  <Button
                    nativeButton={false}
                    className="w-full"
                    render={<Link to="/batches/$batchId" params={{ batchId: unfinishedBatchId }} />}
                  >
                    Open existing result
                  </Button>
                ) : (
                  <Button
                    variant="default"
                    className="w-full"
                    onClick={() => plan.start.mutate()}
                    disabled={
                      !plan.selectedProfileIds.length ||
                      !plan.preview.data ||
                      Boolean(plan.previewBlockers.length) ||
                      Boolean(plan.unusedInputs.length) ||
                      plan.preview.data.execution?.capacity === "unavailable" ||
                      plan.start.isPending
                    }
                  >
                    <Play aria-hidden="true" />
                    {!plan.selectedProfileIds.length
                      ? "Choose where to run"
                      : plan.previewChecking
                        ? "Checking setup…"
                        : plan.start.isPending
                          ? "Starting…"
                          : plan.plannedCases > 1
                            ? executionMode === "all"
                              ? `Run all ${plan.preview.data?.checkCount ?? plan.plannedCases}`
                              : `Run ${value.tests.length === 1 ? "test" : `${value.tests.length} tests`} on one combination`
                            : `Run ${value.tests.length === 1 ? "test" : `all ${value.tests.length} tests`}`}
                  </Button>
                )}
                {plan.preview.error ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={plan.preview.isFetching}
                    onClick={() => void plan.preview.refetch()}
                  >
                    {plan.preview.isFetching ? "Checking…" : "Retry setup check"}
                  </Button>
                ) : null}
              </div>
              {unfinishedBatchId ? (
                <div
                  className="grid gap-2 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm"
                  role="alert"
                >
                  <p>
                    <strong className="font-semibold">
                      This plan has a run that never finished.
                    </strong>{" "}
                    Open the existing result to see where it stopped, or stop it and run the plan
                    again.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={plan.restart.isPending}
                      onClick={() => plan.restart.mutate(unfinishedBatchId)}
                    >
                      <Play aria-hidden="true" />
                      {plan.restart.isPending ? "Stopping…" : "Stop it and run again"}
                    </Button>
                  </div>
                  {plan.restart.error ? (
                    <p className="text-destructive">
                      {plan.restart.error instanceof Error
                        ? plan.restart.error.message
                        : "Relay could not stop that run."}
                    </p>
                  ) : null}
                </div>
              ) : plan.start.error ? (
                <FieldError>
                  {plan.start.error instanceof Error
                    ? plan.start.error.message
                    : "Relay could not start this plan."}
                </FieldError>
              ) : null}
            </section>
          </div>

          {suiteProfileService.schedulePlan ? (
            <PlanDailySchedule
              disabled={
                !plan.selectedProfileIds.length ||
                !plan.preview.data ||
                Boolean(plan.previewBlockers.length) ||
                Boolean(plan.unusedInputs.length) ||
                plan.preview.data.execution?.capacity === "unavailable" ||
                plan.configuration.targetUnavailable ||
                plan.planSchedules.isLoading
              }
              pending={
                plan.schedule.isPending ||
                plan.removeSchedule.isPending ||
                plan.toggleSchedule.isPending
              }
              error={
                plan.toggleSchedule.error ||
                plan.removeSchedule.error ||
                plan.schedule.error ||
                plan.planSchedules.error
              }
              targetName={plan.environments.data
                ?.filter((item) => plan.selectedProfileIds.includes(item.id))
                .map((item) => item.name)
                .join(", ")}
              onRemove={
                suiteProfileService.removePlanSchedule
                  ? (id) => plan.removeSchedule.mutate(id)
                  : undefined
              }
              onSetEnabled={
                suiteProfileService.setPlanScheduleEnabled
                  ? (id, enabled) => plan.toggleSchedule.mutate({ id, enabled })
                  : undefined
              }
              schedules={plan.planSchedules.data ?? []}
              onSave={(input) => plan.schedule.mutate(input)}
            />
          ) : null}

          <PlanRemoveDialog
            appId={appId}
            suiteId={suiteId}
            value={value}
            open={removeOpen}
            onOpenChange={setRemoveOpen}
          />

          {editOpen ? (
            <PlanEditDialog
              appId={appId}
              suiteId={suiteId}
              value={value}
              open={editOpen}
              onOpenChange={setEditOpen}
            />
          ) : null}
        </>
      ) : null}
    </LibraryPage>
  );
}
