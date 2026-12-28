import type { FleetIncident as HostIncident, FleetTriage as HostTriage } from "@relay/protocol";
export type { HostTriage };

export type Signals = {
  evidence: HostTriage["evidence"];
  baseline?: { jobId: string; sameBuild: boolean };
  recurrences: number;
  affected: number;
  mixed?: boolean;
  invalid?: boolean;
  partial?: boolean;
  recoveredOnSameBuild?: boolean;
};

// UI strings come exclusively from these classifications. Never interpolate
// upstream errors, source, labels, filenames, worker output or observed values.
function diagnosis(kind: string, signals: Signals) {
  function explain(category: HostTriage["category"], summary: string, nextAction: string) {
    return { category, summary, nextAction };
  }
  if (signals.invalid)
    return explain(
      "review",
      "The failure report reused an execution ID. Its evidence is unreliable.",
      "Inspect the original execution and the worker journal before scheduling a fresh run.",
    );
  switch (kind) {
    case "setup":
      return explain(
        "setup",
        "Setup failed before the dependent tests could establish a result.",
        "Check the setup step, account and test data. Restore the prerequisites before another run.",
      );
    case "cleanup":
      return explain(
        "cleanup",
        "The runner could not confirm a clean teardown.",
        "Inspect remaining processes and app state. Reset the environment before releasing the worker.",
      );
    case "unfinished":
      return explain(
        "infrastructure",
        "An authorized launch ended without a verified result. Actions may have reached the app.",
        "Inspect the worker, app state and external side effects before releasing the hold. Avoid replaying a submission twice.",
      );
    case "deadline":
      return explain(
        "infrastructure",
        "The run missed its deadline. The affected tests lack a timely result.",
        "Compare queue time and shard duration with the schedule. Check available workers and shared device reservations.",
      );
    case "infrastructure":
    case "run":
      return explain(
        "infrastructure",
        "Runner or environment errors prevented a reliable test verdict.",
        "Check the worker log, app launch, dependencies and permissions before investigating product behavior.",
      );
    case "selector":
      return explain(
        "locator",
        "The expected control could not be found. The screen or locator may have changed.",
        "Compare the failing step with the last passing screen. Confirm the intended control before revising its locator.",
      );
    case "ambiguous":
      return explain(
        "locator",
        "Multiple controls matched the same locator.",
        "Check the failing step and scope the locator to the intended control. Preserve the original assertion.",
      );
    case "retry":
      if (!signals.mixed)
        return explain(
          "review",
          "This check ran multiple times. The attempts do not show both a pass and a failure.",
          "Inspect each attempt and review the retry policy before investigating possible instability.",
        );
      return explain(
        "flake",
        "The same check passed and failed on separate attempts. The outcome may be unstable.",
        "Compare attempts and check for shared state or timing dependencies. Keep the original failure visible.",
      );
    case "assertion":
      if (!signals.partial && signals.baseline && !signals.baseline.sameBuild)
        return explain(
          "regression",
          "The affected checks passed on an earlier build of the same test project. A product regression is possible.",
          "Compare both builds at the failing assertion and inspect changes in app behavior and test data.",
        );
      if (!signals.partial && signals.baseline?.sameBuild)
        return explain(
          "flake",
          "The affected checks previously passed on this build. A timing or state dependency is possible.",
          "Compare worker state, test data and step timing across both runs before changing the assertion.",
        );
      return explain(
        "assertion",
        "An expected result was missing. The evidence does not establish a product regression.",
        "Inspect the assertion and observed state. Compare with a clean run covering the same checks.",
      );
    default:
      return explain(
        "review",
        "The available evidence does not isolate a cause.",
        "Check the first failed step and the worker’s local evidence before repeating any action.",
      );
  }
}

export function triage(item: HostIncident, signals: Signals): HostTriage {
  const diagnosisNow = diagnosis(item.kind, signals);
  const recovered = item.state !== "open";
  const sameBuild = recovered && signals.recoveredOnSameBuild;
  const urgent =
    signals.invalid ||
    signals.recurrences > 0 ||
    item.occurrences >= 3 ||
    signals.affected >= 3 ||
    ["regression", "setup", "infrastructure", "cleanup"].includes(diagnosisNow.category);
  const result: HostTriage = {
    ...diagnosisNow,
    priority: recovered ? "low" : urgent ? "high" : "medium",
    evidence: signals.evidence,
    ...(signals.baseline && !signals.invalid && { baselineJob: signals.baseline.jobId }),
    recurrences: signals.recurrences,
    affectedNow: recovered ? 0 : signals.affected,
  };
  if (recovered) {
    result.recoveredJob = item.lastJob;
    if (
      sameBuild &&
      ["assertion", "selector", "ambiguous", "retry"].includes(item.kind) &&
      !signals.invalid
    ) {
      result.category = "flake";
      result.summary =
        "Every affected check later passed on the same build. The earlier failure may be intermittent.";
    } else if (!signals.invalid) {
      if (item.kind === "assertion" && result.category === "flake") result.category = "assertion";
      result.summary = sameBuild
        ? "Every affected check later passed on this build. Review the original environment and worker evidence."
        : "Every affected check passed in a clean run on a different build.";
    }
    result.nextAction =
      item.state === "resolved"
        ? "Monitor future runs for a recurrence."
        : "Compare the failing and passing evidence before marking the investigation resolved.";
  }
  return result;
}
